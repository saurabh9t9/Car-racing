import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createCommunityTrack,
  deleteAllUserData,
  deleteCommunityTrack,
  deleteUserStudioDraft,
  getTrackById,
  getTrackByMapCode,
  initializeTrackStore,
  listTracks,
  listUserStudioDrafts,
  resetStoreCacheForTests,
  updateCommunityTrack,
  upsertUserStudioDraft,
} from './store';
import { setSupabaseAdminForTests } from './supabase';
import { diffModelSyncManifest } from './supabaseModels';
import { scanAndBuildProjectModelCatalog } from './modelPipeline';
import { createTurboDrifterApp } from '../server';
import {
  getCandidateModelUrls,
  getSupabaseStoragePublicBaseUrl,
  normalizeModelRelativePath,
} from '../src/shared/modelUrls';
import type { CommunityTrackInput } from './store';
import type { SavedProject } from '../src/trackBuilder/types/track';
import { INITIAL_STUDIO_ENV } from '../src/trackBuilder/utils/localDrafts';

function makeSampleInput(name: string): CommunityTrackInput {
  return {
    name,
    author: 'Tester',
    theme: 'alpine',
    roadWidth: 16,
    controlPoints: [
      { x: 0, z: -80 },
      { x: 80, z: 0 },
      { x: 0, z: 80 },
      { x: -80, z: 0 },
    ],
    boostPads: [0.2, 0.6],
    elevationScale: 3.5,
    curbStyle: 'red-white',
    builderTrack: {
      points: [
        { x: 0.5, y: 0.15 },
        { x: 0.85, y: 0.5 },
        { x: 0.5, y: 0.85 },
        { x: 0.15, y: 0.5 },
      ],
      width: 16,
      curbStyle: 'red-white',
      elevationScale: 3.5,
      worldScale: 110,
      closed: true,
    },
    placedProps: [
      {
        instanceId: 'prop-1',
        assetId: 'proj_env_race_drag_start_and_finish_line',
        name: 'Start Gantry',
        position: [0, 0, -80],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
    ],
  };
}

function createInMemorySupabaseMock() {
  const trackRows = new Map<string, Record<string, unknown>>();
  const draftRows = new Map<string, Record<string, unknown>>();
  const storageObjects = new Map<string, Buffer>();

  const client = {
    from: (table: string) => {
      if (table === 'tracks') {
        return {
          select: async () => ({
            data: Array.from(trackRows.values()),
            error: null,
          }),
          upsert: async (row: Record<string, unknown>) => {
            trackRows.set(String(row.id), { ...row });
            return { error: null };
          },
        };
      }
      if (table === 'studio_drafts') {
        return {
          select: () => {
            let ownerFilter: string | null = null;
            let idFilter: string | null = null;
            const chain = {
              eq: (col: string, val: string) => {
                if (col === 'owner_id') ownerFilter = val;
                if (col === 'id') idFilter = val;
                return chain;
              },
              order: () => chain,
              limit: async (n: number) => ({
                data: Array.from(draftRows.values())
                  .filter((r) => (!ownerFilter || r.owner_id === ownerFilter) && (!idFilter || r.id === idFilter))
                  .slice(0, n),
                error: null,
              }),
              maybeSingle: async () => {
                const match = Array.from(draftRows.values()).find(
                  (r) => (!ownerFilter || r.owner_id === ownerFilter) && (!idFilter || r.id === idFilter),
                );
                return { data: match ?? null, error: null };
              },
            };
            return chain;
          },
          insert: async (row: Record<string, unknown>) => {
            const id = String(row.id);
            if (draftRows.has(id)) {
              return { error: { message: 'duplicate key value violates unique constraint' } };
            }
            draftRows.set(id, { ...row });
            return { error: null };
          },
          update: (patch: Record<string, unknown>) => {
            const filters: Record<string, string> = {};
            const chain = {
              eq: (col: string, val: string) => {
                filters[col] = val;
                if (filters.id && filters.owner_id) {
                  const existing = draftRows.get(filters.id);
                  if (existing && existing.owner_id === filters.owner_id) {
                    draftRows.set(filters.id, { ...existing, ...patch });
                  }
                  return Promise.resolve({ error: null });
                }
                return chain;
              },
            };
            return chain;
          },
          upsert: async (row: Record<string, unknown>) => {
            draftRows.set(String(row.id), { ...row });
            return { error: null };
          },
          delete: () => {
            const filters: Record<string, string> = {};
            const chain = {
              eq: (col: string, val: string) => {
                filters[col] = val;
                if (filters.id && filters.owner_id) {
                  const existing = draftRows.get(filters.id);
                  if (existing && existing.owner_id === filters.owner_id) {
                    draftRows.delete(filters.id);
                  }
                  return Promise.resolve({ error: null });
                }
                return chain;
              },
            };
            return chain;
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    storage: {
      from: (bucket: string) => {
        assert.equal(bucket, 'track-assets');
        return {
          upload: async (objPath: string, data: Buffer) => {
            storageObjects.set(objPath, Buffer.from(data));
            return { error: null };
          },
          download: async (objPath: string) => {
            const buf = storageObjects.get(objPath);
            if (!buf) return { data: null, error: { message: 'Not found' } };
            return {
              data: {
                arrayBuffer: async () =>
                  buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
              },
              error: null,
            };
          },
          remove: async (paths: string[]) => {
            for (const p of paths) storageObjects.delete(p);
            return { error: null };
          },
        };
      },
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    trackRows,
    draftRows,
    storageObjects,
  };
}

test('global track store separates object storage, preserves Map Code on in-place update, enforces ownership, and soft-deletes cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-store-test-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');

  try {
    setSupabaseAdminForTests(null);
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

    const created = await createCommunityTrack(makeSampleInput('Apex Valley'), {
      creatorId: 'creator-A',
    });

    assert.ok(created.id.startsWith('trk-'));
    assert.ok(created.mapCode);
    assert.match(created.mapCode, /^TD-[A-Z0-9]{6}$/);
    assert.equal(created.version, 1);
    assert.equal(created.status, 'published');
    assert.equal(created.placedProps?.length, 1);

    // Lightweight metadata index should NOT inline heavy builder assets
    const rawIndex = JSON.parse(fs.readFileSync(tracksFile, 'utf8')) as Array<Record<string, unknown>>;
    const indexedEntry = rawIndex.find((r) => r.id === created.id)!;
    assert.ok(indexedEntry);
    assert.equal('builderTrack' in indexedEntry, false);
    assert.equal('placedProps' in indexedEntry, false);

    // Compressed object-storage file must exist
    const assetGzPath = path.join(objectDir, `${created.id}.json.gz`);
    assert.equal(fs.existsSync(assetGzPath), true);

    // Discoverable by permanent Map Code
    const foundByCode = getTrackByMapCode(created.mapCode.toLowerCase());
    assert.equal(foundByCode?.id, created.id);
    assert.equal(foundByCode?.placedProps?.length, 1);

    // Non-owner cannot modify or delete
    const deniedUpdate = await updateCommunityTrack(
      created.id,
      { creatorId: 'creator-B', isAdmin: false },
      makeSampleInput('Hijacked'),
    );
    assert.equal(deniedUpdate.ok, false);
    if (!deniedUpdate.ok) assert.equal(deniedUpdate.status, 403);

    const deniedDelete = await deleteCommunityTrack(created.id, {
      creatorId: 'creator-B',
      isAdmin: false,
    });
    assert.equal(deniedDelete.ok, false);
    if (!deniedDelete.ok) assert.equal(deniedDelete.status, 403);

    // Original creator republishes in-place: Map Code preserved, version incremented 1 -> 2
    const updatedRes = await updateCommunityTrack(
      created.id,
      { creatorId: 'creator-A', isAdmin: false },
      makeSampleInput('Apex Valley Evo'),
    );
    assert.equal(updatedRes.ok, true);
    if (updatedRes.ok) {
      assert.equal(updatedRes.track.id, created.id);
      assert.equal(updatedRes.track.mapCode, created.mapCode);
      assert.equal(updatedRes.track.version, 2);
      assert.equal(updatedRes.track.name, 'Apex Valley Evo');
    }

    // Scope 'mine' shows only creator-A tracks unless isAdmin=true
    assert.equal(listTracks({ scope: 'mine', creatorId: 'creator-A' }).length, 1);
    assert.equal(listTracks({ scope: 'mine', creatorId: 'creator-B' }).length, 0);
    assert.equal(listTracks({ scope: 'mine', creatorId: 'creator-B', isAdmin: true }).length, 1);

    // Admin can delete permanently (soft-delete status + purges object asset)
    const deletedRes = await deleteCommunityTrack(created.id, {
      creatorId: 'creator-B',
      isAdmin: true,
    });
    assert.equal(deletedRes.ok, true);
    assert.equal(fs.existsSync(assetGzPath), false);
    assert.equal(getTrackById(created.id), undefined);
    assert.equal(getTrackByMapCode(created.mapCode!), undefined);
    assert.equal(
      listTracks().some((t) => t.id === created.id),
      false,
    );
  } finally {
    setSupabaseAdminForTests(undefined);
    resetStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Supabase-primary mode migrates legacy local tracks, persists track writes & storage, and manages cloud studio drafts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-supa-store-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');
  const OWNER_UUID = '11111111-1111-4111-8111-111111111111';

  try {
    // 1. Seed a legacy local community track before Supabase is enabled
    setSupabaseAdminForTests(null);
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });
    const legacy = await createCommunityTrack(makeSampleInput('Legacy Local Track'), {
      creatorId: OWNER_UUID,
    });

    // 2. Enable Supabase and initialize store -> migrates legacy track + heavy gzip asset to Supabase
    const mock = createInMemorySupabaseMock();
    setSupabaseAdminForTests(mock.client);
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });
    await initializeTrackStore();

    assert.equal(mock.trackRows.has(legacy.id), true);
    assert.equal(mock.storageObjects.has(`${OWNER_UUID}/${legacy.id}.json.gz`), true);
    assert.equal(getTrackById(legacy.id)?.placedProps?.length, 1);

    // 3. Create, update, and soft-delete a new track directly in Supabase
    const cloudTrack = await createCommunityTrack(makeSampleInput('Supabase GP'), {
      creatorId: OWNER_UUID,
      ownerId: OWNER_UUID,
    });
    assert.equal(mock.trackRows.has(cloudTrack.id), true);
    assert.equal(mock.storageObjects.has(`${OWNER_UUID}/${cloudTrack.id}.json.gz`), true);

    const updatedCloud = await updateCommunityTrack(
      cloudTrack.id,
      { creatorId: OWNER_UUID, isAdmin: false },
      makeSampleInput('Supabase GP v2'),
    );
    assert.equal(updatedCloud.ok, true);
    assert.equal(mock.trackRows.get(cloudTrack.id)?.name, 'Supabase GP v2');
    assert.equal(mock.trackRows.get(cloudTrack.id)?.version, 2);

    const deletedCloud = await deleteCommunityTrack(cloudTrack.id, {
      creatorId: OWNER_UUID,
      isAdmin: false,
    });
    assert.equal(deletedCloud.ok, true);
    assert.equal(mock.trackRows.get(cloudTrack.id)?.status, 'deleted');
    assert.equal(mock.storageObjects.has(`${OWNER_UUID}/${cloudTrack.id}.json.gz`), false);

    // 4. Cloud Studio Drafts CRUD (`public.studio_drafts`)
    const draftInput: SavedProject = {
      id: 'draft-cloud-1',
      name: 'Sunset Hairpin Draft',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      track: makeSampleInput('Draft').builderTrack!,
      environment: { ...INITIAL_STUDIO_ENV },
      props: [],
    };

    const upsertRes = await upsertUserStudioDraft(OWNER_UUID, draftInput);
    assert.equal(upsertRes.ok, true);
    assert.equal(mock.draftRows.has('draft-cloud-1'), true);

    const listedDrafts = await listUserStudioDrafts(OWNER_UUID);
    assert.equal(listedDrafts.length, 1);
    assert.equal(listedDrafts[0].name, 'Sunset Hairpin Draft');

    const delDraftRes = await deleteUserStudioDraft(OWNER_UUID, 'draft-cloud-1');
    assert.equal(delDraftRes.ok, true);
    assert.equal(mock.draftRows.size, 0);
  } finally {
    setSupabaseAdminForTests(undefined);
    resetStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Supabase track store handles missing public.tracks schema cache (PGRST205) cleanly without failing reads or writes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-supa-missing-schema-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');

  try {
    const missingSchemaMock = {
      from: () => ({
        select: async () => ({
          data: null,
          error: {
            code: 'PGRST205',
            message: "Could not find the table 'public.tracks' in the schema cache",
          },
        }),
        upsert: async () => ({
          error: {
            code: 'PGRST205',
            message: "Could not find the table 'public.tracks' in the schema cache",
          },
        }),
      }),
    } as unknown as SupabaseClient;

    setSupabaseAdminForTests(missingSchemaMock);
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

    await initializeTrackStore();
    assert.ok(listTracks().length >= 1);

    const created = await createCommunityTrack(makeSampleInput('Fallback Track'), {
      creatorId: '11111111-1111-4111-8111-111111111111',
    });
    assert.equal(created.name, 'Fallback Track');
    assert.equal(fs.existsSync(path.join(objectDir, `${created.id}.json.gz`)), true);
  } finally {
    setSupabaseAdminForTests(undefined);
    resetStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanAndBuildProjectModelCatalog exposes all existing project env props and cars as compressed assets', async () => {
  const items = await scanAndBuildProjectModelCatalog(false);
  assert.ok(items.length >= 50, `Expected >= 50 project GLBs, got ${items.length}`);

  const categories = new Set(items.map((i) => i.category));
  assert.equal(categories.has('vehicles'), true);
  assert.equal(categories.has('structures'), true);
  assert.equal(categories.has('safety'), true);
  assert.equal(categories.has('scenery'), true);

  for (const item of items) {
    assert.ok(item.glbUrl.startsWith('/models/'));
    assert.ok(item.optimizedUrl.startsWith('/optimized-models/'));
    assert.equal(item.compressed, true);
  }
});

test('modelUrls CDN/fallback resolver and diffModelSyncManifest idempotency work reliably', () => {
  const cdnBase = getSupabaseStoragePublicBaseUrl('https://demo-proj.supabase.co/');
  assert.equal(cdnBase, 'https://demo-proj.supabase.co/storage/v1/object/public/game-models');
  assert.equal(getSupabaseStoragePublicBaseUrl(''), '');

  assert.equal(normalizeModelRelativePath('/models/2025_bmw_m4_gt3_evo_g82.glb'), '2025_bmw_m4_gt3_evo_g82.glb');
  assert.equal(
    normalizeModelRelativePath('/optimized-models/env/sakura%20pass/cherry_blossom_trees.glb'),
    'env/sakura pass/cherry_blossom_trees.glb',
  );
  assert.equal(
    normalizeModelRelativePath(`${cdnBase}/env/pine_tall_a.glb`),
    'env/pine_tall_a.glb',
  );
  assert.throws(() => normalizeModelRelativePath('/models/../secret.txt'));

  const candidate = getCandidateModelUrls('/models/env/sakura pass/cherry_blossom_trees.glb', cdnBase);
  assert.equal(candidate.localFallbackUrl, '/models/env/sakura%20pass/cherry_blossom_trees.glb');
  assert.deepEqual(candidate.urls, [
    `${cdnBase}/env/sakura%20pass/cherry_blossom_trees.glb`,
    '/models/env/sakura%20pass/cherry_blossom_trees.glb',
  ]);

  const localOnly = getCandidateModelUrls('/models/supra.glb', '');
  assert.deepEqual(localOnly.urls, ['/models/supra.glb']);

  const localAssets = [
    { relativePath: 'supra.glb', size: 1200, sha256: 'hash-a' },
    { relativePath: 'env/pine.glb', size: 800, sha256: 'hash-b' },
  ];
  const manifest = {
    'supra.glb': { size: 1200, sha256: 'hash-a' },
    'env/pine.glb': { size: 800, sha256: 'hash-b' },
  };
  assert.equal(diffModelSyncManifest(localAssets, manifest, false).length, 0);
  assert.equal(diffModelSyncManifest(localAssets, { 'supra.glb': { size: 1200, sha256: 'hash-a' } }, false).length, 1);
  assert.equal(
    diffModelSyncManifest(localAssets, { ...manifest, 'env/pine.glb': { size: 801, sha256: 'hash-b' } }, false).length,
    1,
  );
  assert.equal(diffModelSyncManifest(localAssets, manifest, true).length, 2);
});

test('/api/models/config and /api/models/catalog expose CDN URLs when SUPABASE_URL is set', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = 'https://cdn-unit-test.supabase.co';
  const runtime = await createTurboDrifterApp({
    enableVite: false,
    enableModelWatcher: false,
    enableRaceLoop: false,
  });
  await new Promise<void>((resolve) => {
    runtime.server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (runtime.server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const cfgRes = await fetch(`${baseUrl}/api/models/config`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as { cdnBaseUrl: string; bucket: string };
    assert.equal(cfgJson.bucket, 'game-models');
    assert.equal(cfgJson.cdnBaseUrl, 'https://cdn-unit-test.supabase.co/storage/v1/object/public/game-models');

    const catRes = await fetch(`${baseUrl}/api/models/catalog?refresh=1`);
    assert.equal(catRes.status, 200);
    const catJson = (await catRes.json()) as {
      cdnBaseUrl: string;
      models: Array<{ cdnUrl?: string; glbUrl: string }>;
    };
    assert.equal(catJson.cdnBaseUrl, cfgJson.cdnBaseUrl);
    assert.ok(catJson.models.length >= 50);
    assert.ok(catJson.models[0].cdnUrl?.startsWith(cfgJson.cdnBaseUrl));
  } finally {
    await runtime.close();
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
  }
});

test('deleteAllUserData purges owned tracks, storage assets, and studio drafts while preserving built-ins and other creators', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-del-user-data-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');
  const USER_A = '11111111-1111-4111-8111-111111111111';
  const USER_B = '22222222-2222-4222-8222-222222222222';

  const deletedTrackEq: Array<[string, string]> = [];
  const deletedDraftEq: Array<[string, string]> = [];
  const removedStoragePaths: string[] = [];

  try {
    setSupabaseAdminForTests(null);
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

    const trackA = await createCommunityTrack(makeSampleInput('User A Track'), { creatorId: USER_A, ownerId: USER_A });
    const trackB = await createCommunityTrack(makeSampleInput('User B Track'), { creatorId: USER_B, ownerId: USER_B });
    const builtInCount = listTracks().filter((t) => t.isBuiltIn).length;
    assert.ok(builtInCount >= 1);

    const mockAdmin = {
      from: (table: string) => ({
        delete: () => ({
          eq: async (col: string, val: string) => {
            if (table === 'tracks') deletedTrackEq.push([col, val]);
            if (table === 'studio_drafts') deletedDraftEq.push([col, val]);
            return { error: null };
          },
        }),
      }),
      storage: {
        from: () => ({
          list: async () => ({ data: [{ name: `${trackA.id}.json.gz` }], error: null }),
          remove: async (paths: string[]) => {
            removedStoragePaths.push(...paths);
            return { error: null };
          },
        }),
      },
    } as unknown as SupabaseClient;

    setSupabaseAdminForTests(mockAdmin);
    const { deletedTrackCount } = await deleteAllUserData(USER_A);

    assert.equal(deletedTrackCount, 1);
    assert.equal(getTrackById(trackA.id), undefined);
    assert.ok(getTrackById(trackB.id));
    assert.equal(listTracks().filter((t) => t.isBuiltIn).length, builtInCount);
    assert.deepEqual(deletedTrackEq, [['owner_id', USER_A]]);
    assert.deepEqual(deletedDraftEq, [['owner_id', USER_A]]);
    assert.equal(removedStoragePaths.includes(`${USER_A}/${trackA.id}.json.gz`), true);
  } finally {
    setSupabaseAdminForTests(undefined);
    resetStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
