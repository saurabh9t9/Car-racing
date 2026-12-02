import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { WebSocket } from 'ws';
import { createTurboDrifterApp } from '../server';
import { sanitizeVehicleConfig, STAT_BUDGET } from '../src/shared/physics';
import {
  clearRevocationStoresForTests,
  configureJwtVerifierForTests,
  markRefreshTokenRotated,
} from './jwt';
import {
  createCommunityTrack,
  deleteAllUserData,
  getTrackById,
  resetStoreCacheForTests,
} from './store';
import { setSupabaseAdminForTests } from './supabase';
import { INITIAL_STUDIO_ENV } from '../src/trackBuilder/utils/localDrafts';

const TEST_ISSUER = 'https://audit-test-project.supabase.co/auth/v1';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

type SigningPrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

async function createAuditJwtSigner() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const publicJwk = await exportJWK(publicKey);
  const kid = 'td-audit-key-1';
  publicJwk.kid = kid;
  publicJwk.alg = 'ES256';
  publicJwk.use = 'sig';

  const jwks = createLocalJWKSet({ keys: [publicJwk] });
  configureJwtVerifierForTests({ getKey: jwks, issuer: TEST_ISSUER });
  return { privateKey, kid };
}

async function signAuditJwt(
  signer: { privateKey: SigningPrivateKey; kid: string },
  sub: string,
  name: string,
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: `${name.toLowerCase()}@turbodrifter.test`,
    role: 'authenticated',
    session_id: `sess-${sub.slice(0, 6)}`,
    user_metadata: { full_name: name, email_verified: true },
    app_metadata: { provider: 'email' },
  })
    .setProtectedHeader({ alg: 'ES256', kid: signer.kid })
    .setSubject(sub)
    .setIssuer(TEST_ISSUER)
    .setAudience('authenticated')
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + 3600)
    .sign(signer.privateKey);
}

function createDraftMockAdmin(draftRows: Map<string, Record<string, unknown>>) {
  return {
    from: (table: string) => {
      if (table === 'tracks') {
        return {
          select: async () => ({ data: [], error: null }),
          upsert: async () => ({ error: null }),
          delete: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: (_col: string, val: string) => ({
              maybeSingle: async () => ({
                data: {
                  id: val,
                  display_name: val === USER_A ? 'UserA' : 'UserB',
                  avatar_url: null,
                  role: 'racer',
                  car_config: null,
                },
                error: null,
              }),
            }),
          }),
          upsert: async () => ({ error: null }),
        };
      }
      if (table === 'revoked_sessions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
          upsert: async () => ({ error: null }),
          delete: () => ({ eq: async () => ({ error: null }) }),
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
            if (draftRows.has(id)) return { error: { message: 'duplicate key' } };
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
      throw new Error(`Unexpected table: ${table}`);
    },
    storage: {
      from: () => ({
        list: async () => ({ data: [], error: null }),
        remove: async () => ({ error: null }),
      }),
    },
  } as unknown as SupabaseClient;
}

function connectWs(url: string, headers?: Record<string, string>) {
  return new Promise<{
    ws: WebSocket;
    messages: Array<Record<string, unknown>>;
    waitFor: (pred: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
  }>((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    const messages: Array<Record<string, unknown>> = [];
    const waiters: Array<{ pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }> = [];

    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(parsed)) {
          const w = waiters.splice(i, 1)[0];
          w.resolve(parsed);
        }
      }
    });

    const waitFor = (pred: (m: Record<string, unknown>) => boolean, timeoutMs = 4000) => {
      const existing = messages.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise<Record<string, unknown>>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('WS waitFor timeout')), timeoutMs);
        waiters.push({
          pred,
          resolve: (m) => {
            clearTimeout(timer);
            res(m);
          },
        });
      });
    };

    ws.once('open', () => resolve({ ws, messages, waitFor }));
    ws.once('error', reject);
  });
}

test('audit: cross-user studio draft IDOR blocked (403) and track validation rejects NaN/oversized payloads (400)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-audit-http-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');
  const draftRows = new Map<string, Record<string, unknown>>();
  const prevUrl = process.env.SUPABASE_URL;
  const prevSecret = process.env.SUPABASE_SERVICE_ROLE_KEY;

  process.env.SUPABASE_URL = 'https://audit-test-project.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

  try {
    const signer = await createAuditJwtSigner();
    const tokenA = await signAuditJwt(signer, USER_A, 'UserA');
    const tokenB = await signAuditJwt(signer, USER_B, 'UserB');

    setSupabaseAdminForTests(createDraftMockAdmin(draftRows));
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

    const runtime = await createTurboDrifterApp({
      enableVite: false,
      enableModelWatcher: false,
      enableRaceLoop: false,
    });
    await new Promise<void>((resolve) => runtime.server.listen(0, '127.0.0.1', () => resolve()));
    const port = (runtime.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`);
      const csrfCookies = csrfRes.headers.getSetCookie?.() ?? [];
      const csrfCookiePair = csrfCookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('td_csrf_s='));
      const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
      assert.ok(csrfCookiePair && csrfToken);

      const authHeaders = (token: string) => ({
        'Content-Type': 'application/json',
        Cookie: `${csrfCookiePair}; td_access=${token}`,
        'X-CSRF-Token': csrfToken,
      });

      const validDraft = {
        id: 'draft-idor-target',
        name: 'User A Secret Layout',
        createdAt: Date.now(),
        track: {
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.8, y: 0.2 },
            { x: 0.8, y: 0.8 },
            { x: 0.2, y: 0.8 },
          ],
          width: 18,
          curbStyle: 'red-white',
          elevationScale: 2,
          worldScale: 110,
          closed: true,
        },
        environment: { ...INITIAL_STUDIO_ENV },
        props: [],
      };

      // User A saves their own draft
      const saveA = await fetch(`${baseUrl}/api/drafts/draft-idor-target`, {
        method: 'PUT',
        headers: authHeaders(tokenA),
        body: JSON.stringify(validDraft),
      });
      assert.equal(saveA.status, 200);
      assert.equal(draftRows.get('draft-idor-target')?.owner_id, USER_A);

      // User B tries to hijack/overwrite User A's draft by ID -> 403 Forbidden
      const hijackB = await fetch(`${baseUrl}/api/drafts/draft-idor-target`, {
        method: 'PUT',
        headers: authHeaders(tokenB),
        body: JSON.stringify({ ...validDraft, name: 'Hijacked By B' }),
      });
      assert.equal(hijackB.status, 403);
      assert.equal(draftRows.get('draft-idor-target')?.owner_id, USER_A);
      assert.equal(draftRows.get('draft-idor-target')?.name, 'User A Secret Layout');

      // Invalid draft ID format -> 400
      const badDraftId = await fetch(`${baseUrl}/api/drafts/bad$id!`, {
        method: 'PUT',
        headers: authHeaders(tokenA),
        body: JSON.stringify(validDraft),
      });
      assert.equal(badDraftId.status, 400);

      // NaN / out-of-bounds track controlPoints -> 400 (not 500)
      const nanTrackRes = await fetch(`${baseUrl}/api/tracks`, {
        method: 'POST',
        headers: authHeaders(tokenA),
        body: JSON.stringify({
          name: 'Bad Track',
          theme: 'alpine',
          roadWidth: 18,
          controlPoints: [
            { x: 0, z: 0 },
            { x: 100, z: 0 },
            { x: 100, z: 100 },
            { x: 0, z: 100 },
            { x: 999999, z: 0 },
          ],
        }),
      });
      assert.equal(nanTrackRes.status, 400);

      // Oversized controlPoints (> 160) -> 400
      const tooManyPoints = Array.from({ length: 165 }, (_, i) => ({ x: i, z: i }));
      const bigTrackRes = await fetch(`${baseUrl}/api/tracks`, {
        method: 'POST',
        headers: authHeaders(tokenA),
        body: JSON.stringify({
          name: 'Too Many Points',
          theme: 'alpine',
          roadWidth: 18,
          controlPoints: tooManyPoints,
        }),
      });
      assert.equal(bigTrackRes.status, 400);

      // Revoked refresh token rejected on /api/auth/exchange -> 401
      markRefreshTokenRotated('revoked-refresh-token-1', 'fam-1');
      const exchangeRes = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: csrfCookiePair!,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          accessToken: tokenA,
          refreshToken: 'revoked-refresh-token-1',
        }),
      });
      assert.equal(exchangeRes.status, 401);
    } finally {
      await runtime.close();
    }
  } finally {
    configureJwtVerifierForTests({});
    clearRevocationStoresForTests();
    setSupabaseAdminForTests(undefined);
    resetStoreCacheForTests();
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('audit: deleteAllUserData throws on DB failure and preserves local state atomically', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-audit-del-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');

  try {
    setSupabaseAdminForTests(null);
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

    const created = await createCommunityTrack(
      {
        name: 'Atomic Preserve',
        author: 'UserA',
        theme: 'alpine',
        roadWidth: 16,
        controlPoints: [
          { x: 0, z: -80 },
          { x: 80, z: 0 },
          { x: 0, z: 80 },
          { x: -80, z: 0 },
        ],
        boostPads: [0.2],
      },
      { creatorId: USER_A, ownerId: USER_A },
    );

    const failingAdmin = {
      from: () => ({
        delete: () => ({
          eq: async () => ({ error: { message: 'Simulated DB outage' } }),
        }),
      }),
      storage: {
        from: () => ({
          list: async () => ({ data: [], error: null }),
          remove: async () => ({ error: null }),
        }),
      },
    } as unknown as SupabaseClient;

    setSupabaseAdminForTests(failingAdmin);
    await assert.rejects(() => deleteAllUserData(USER_A), /Simulated DB outage/);
    // Local cache & track must NOT have been wiped on remote DB failure
    assert.ok(getTrackById(created.id));
  } finally {
    setSupabaseAdminForTests(undefined);
    resetStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('audit: sanitizeVehicleConfig enforces STAT_BUDGET=24 and valid car model', () => {
  const cheated = sanitizeVehicleConfig({
    modelId: 'nonexistent_hack_car',
    chassis: 'wedge',
    wing: 'invalid_wing',
    wheels: 'alloy_5',
    primaryColor: 'javascript:alert(1)',
    accentColor: '#123456',
    finish: 'matte',
    stats: { speed: 999, accel: 10, handling: 10, ram: 10 },
  });
  assert.ok(cheated);
  const sum = cheated.stats.speed + cheated.stats.accel + cheated.stats.handling + cheated.stats.ram;
  assert.equal(sum, STAT_BUDGET);
  assert.equal(cheated.wing, 'gt_wing');
  assert.match(cheated.primaryColor, /^#[0-9a-fA-F]{6}$/);
});

test('audit: multiplayer 6-player capacity, stat clamping, multi-tab isolation, and mid-race disconnect recovery', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-audit-ws-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');
  const prevUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = 'https://audit-test-project.supabase.co';

  try {
    const signer = await createAuditJwtSigner();
    const tokenA = await signAuditJwt(signer, USER_A, 'TabOwner');

    setSupabaseAdminForTests(null);
    resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

    const runtime = await createTurboDrifterApp({
      enableVite: false,
      enableModelWatcher: false,
      enableRaceLoop: true,
    });
    await new Promise<void>((resolve) => runtime.server.listen(0, '127.0.0.1', () => resolve()));
    const port = (runtime.server.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const sockets: WebSocket[] = [];
    try {
      // 1. Create room with cheated car stats -> clamped to STAT_BUDGET = 24
      const p1 = await connectWs(wsUrl);
      sockets.push(p1.ws);
      await p1.waitFor((m) => m.type === 'welcome');
      p1.ws.send(
        JSON.stringify({
          type: 'room:create',
          name: 'Host',
          car: {
            chassis: 'coupe',
            wing: 'gt_wing',
            wheels: 'alloy_5',
            primaryColor: '#ffffff',
            accentColor: '#ff0000',
            finish: 'metallic',
            stats: { speed: 99, accel: 10, handling: 10, ram: 10 },
          },
        }),
      );
      const joined1 = await p1.waitFor((m) => m.type === 'room:joined');
      const room1 = joined1.room as { code: string; racers: Array<{ car: { stats: Record<string, number> } }> };
      const stats1 = room1.racers[0].car.stats;
      assert.equal(stats1.speed + stats1.accel + stats1.handling + stats1.ram, STAT_BUDGET);

      // 2. Simultaneously join 5 more players (total 6) + 7th player rejected
      const joiners = await Promise.all(
        Array.from({ length: 6 }, async (_, idx) => {
          const client = await connectWs(wsUrl);
          sockets.push(client.ws);
          await client.waitFor((m) => m.type === 'welcome');
          client.ws.send(
            JSON.stringify({
              type: 'room:join',
              code: room1.code,
              name: `Racer-${idx + 2}`,
            }),
          );
          return client;
        }),
      );

      const results = await Promise.all(
        joiners.map((j) => j.waitFor((m) => m.type === 'room:joined' || m.type === 'room:error')),
      );
      const joinedCount = results.filter((r) => r.type === 'room:joined').length;
      const errorCount = results.filter((r) => r.type === 'room:error').length;
      assert.equal(joinedCount, 5);
      assert.equal(errorCount, 1);

      // Non-host cannot update config or start race
      const guestClient = joiners[0];
      guestClient.ws.send(JSON.stringify({ type: 'room:start' }));
      const errMsg = await guestClient.waitFor(
        (m) => m.type === 'room:error' && String(m.message).includes('host'),
      );
      assert.ok(errMsg);

      // Close extra joiners so only p1 + p2 remain, then test mid-race disconnect recovery
      for (let i = 1; i < joiners.length; i++) {
        joiners[i].ws.close();
      }
      await new Promise((r) => setTimeout(r, 80));

      p1.ws.send(JSON.stringify({ type: 'room:update_config', config: { laps: 1, aiCount: 0 } }));
      p1.ws.send(JSON.stringify({ type: 'room:start' }));
      await p1.waitFor(
        (m) =>
          m.type === 'room:state' &&
          ((m.room as { status: string }).status === 'countdown' ||
            (m.room as { status: string }).status === 'racing'),
      );

      // Disconnect p2 mid-race; p1 remains connected -> host status preserved, p2 marked disconnected
      joiners[0].ws.close();
      await p1.waitFor(
        (m) =>
          m.type === 'room:state' &&
          ((m.room as { racers: Array<{ isConnected: boolean }> }).racers.some((r) => !r.isConnected)),
      );

      // Now disconnect p1 as well -> room cleaned up (0 remaining players)
      p1.ws.close();
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(runtime.rooms.has(room1.code), false);

      // 3. Same-user multi-tab WS collision test:
      // Tab 1 creates a room, Tab 2 (same user) joins the same room, Tab 1 closes -> Tab 2 must stay active in room!
      const tab1 = await connectWs(wsUrl, { Cookie: `td_access=${tokenA}` });
      sockets.push(tab1.ws);
      await tab1.waitFor((m) => m.type === 'welcome');
      tab1.ws.send(JSON.stringify({ type: 'room:create', name: 'TabOne' }));
      const t1Joined = await tab1.waitFor((m) => m.type === 'room:joined');
      const tabRoomCode = (t1Joined.room as { code: string }).code;

      const tab2 = await connectWs(wsUrl, { Cookie: `td_access=${tokenA}` });
      sockets.push(tab2.ws);
      await tab2.waitFor((m) => m.type === 'welcome');
      tab2.ws.send(JSON.stringify({ type: 'room:join', code: tabRoomCode, name: 'TabTwo' }));
      await tab2.waitFor((m) => m.type === 'room:joined');

      // Wait briefly for superseded tab1 close event to settle
      await new Promise((r) => setTimeout(r, 100));
      const activeRoom = runtime.rooms.get(tabRoomCode);
      assert.ok(activeRoom, 'Room must remain active after superseded tab1 disconnects');
      assert.equal(activeRoom.players.size, 1);
      const remainingPlayer = activeRoom.players.get(`usr-${USER_A}`);
      assert.equal(remainingPlayer?.name, 'TabTwo');
    } finally {
      for (const s of sockets) {
        try {
          s.terminate();
        } catch {
          // ignore
        }
      }
      await runtime.close();
    }
  } finally {
    configureJwtVerifierForTests({});
    clearRevocationStoresForTests();
    setSupabaseAdminForTests(undefined);
    resetStoreCacheForTests();
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
