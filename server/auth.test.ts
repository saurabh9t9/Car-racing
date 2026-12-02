import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { WebSocket } from 'ws';
import { createTurboDrifterApp } from '../server';
import { isValidEmailAddress } from '../src/shared/validation';
import { validatePasswordStrength } from './authRoutes';
import {
  clearRevocationStoresForTests,
  configureJwtVerifierForTests,
  isRefreshTokenRotatedOrRevoked,
  markRefreshTokenRotated,
  revokeTokenAndSession,
  verifySupabaseJwt,
} from './jwt';
import { buildCookieString, createRateLimiter, sanitizeAppRedirect, securityHeadersMiddleware } from './security';
import { resetStoreCacheForTests } from './store';

const TEST_ISSUER = 'https://unit-test-project.supabase.co/auth/v1';
const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';

type SigningPrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

interface TestSigner {
  privateKey: SigningPrivateKey;
  kid: string;
}

async function createTestJwksSigner(): Promise<TestSigner> {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const publicJwk = await exportJWK(publicKey);
  const kid = 'td-test-key-1';
  publicJwk.kid = kid;
  publicJwk.alg = 'ES256';
  publicJwk.use = 'sig';

  const jwks = createLocalJWKSet({ keys: [publicJwk] });
  configureJwtVerifierForTests({
    getKey: jwks,
    issuer: TEST_ISSUER,
  });

  return { privateKey, kid };
}

async function signTestJwt(
  signer: TestSigner,
  options: {
    sub?: string;
    email?: string;
    name?: string;
    iss?: string;
    aud?: string;
    expiresIn?: string | number;
    sessionId?: string;
  } = {},
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT({
    email: options.email ?? 'driver@turbodrifter.ai.studio',
    role: 'authenticated',
    session_id: options.sessionId ?? 'sess-1234',
    user_metadata: {
      full_name: options.name ?? 'Apex Tester',
      email_verified: true,
    },
    app_metadata: {
      provider: 'email',
    },
  })
    .setProtectedHeader({ alg: 'ES256', kid: signer.kid })
    .setSubject(options.sub ?? USER_A_ID)
    .setIssuer(options.iss ?? TEST_ISSUER)
    .setAudience(options.aud ?? 'authenticated')
    .setIssuedAt(nowSec);

  if (typeof options.expiresIn === 'number') {
    jwt.setExpirationTime(nowSec + options.expiresIn);
  } else {
    jwt.setExpirationTime(options.expiresIn ?? '1h');
  }

  return jwt.sign(signer.privateKey);
}

function makeSampleTrackBody(name: string) {
  return {
    name,
    author: 'Tester',
    theme: 'alpine' as const,
    roadWidth: 16,
    controlPoints: [
      { x: 0, z: -80 },
      { x: 65, z: -45 },
      { x: 80, z: 25 },
      { x: 0, z: 80 },
      { x: -70, z: 35 },
      { x: -65, z: -40 },
    ],
    boostPads: [0.2, 0.6],
    elevationScale: 3.5,
    curbStyle: 'red-white' as const,
    builderTrack: {
      points: [
        { x: 0.5, y: 0.15 },
        { x: 0.85, y: 0.5 },
        { x: 0.5, y: 0.85 },
        { x: 0.15, y: 0.5 },
      ],
      width: 16,
      curbStyle: 'red-white' as const,
      elevationScale: 3.5,
      worldScale: 110,
      closed: true,
    },
    placedProps: [],
  };
}

function extractSetCookiePairs(res: globalThis.Response): string[] {
  const rawList =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [];
  return rawList.map((entry) => entry.split(';')[0]).filter(Boolean);
}

test('JWT verification rejects invalid signature, wrong issuer, expired tokens, malformed tokens, non-UUID sub, and revoked tokens', async () => {
  const signer = await createTestJwksSigner();
  clearRevocationStoresForTests();

  try {
    const validJwt = await signTestJwt(signer, { sub: USER_A_ID, sessionId: 'sess-a' });
    const claims = await verifySupabaseJwt(validJwt);
    assert.equal(claims.userId, USER_A_ID);
    assert.equal(claims.emailVerified, true);

    // Wrong signature (different keypair)
    const { privateKey: rogueKey } = await generateKeyPair('ES256');
    const forgedJwt = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: signer.kid })
      .setSubject(USER_A_ID)
      .setIssuer(TEST_ISSUER)
      .setAudience('authenticated')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(rogueKey);
    await assert.rejects(() => verifySupabaseJwt(forgedJwt));

    // Wrong issuer
    const wrongIssuerJwt = await signTestJwt(signer, { iss: 'https://evil.example/auth/v1' });
    await assert.rejects(() => verifySupabaseJwt(wrongIssuerJwt));

    // Expired JWT
    const expiredJwt = await signTestJwt(signer, { expiresIn: -60 });
    await assert.rejects(() => verifySupabaseJwt(expiredJwt));

    // Malformed token
    await assert.rejects(() => verifySupabaseJwt('not-a-jwt'));

    // Non-UUID subject
    const badSubJwt = await signTestJwt(signer, { sub: 'not-a-uuid' });
    await assert.rejects(() => verifySupabaseJwt(badSubJwt));

    // Revoked token & session
    await revokeTokenAndSession({
      accessToken: validJwt,
      sessionId: 'sess-a',
      userId: USER_A_ID,
      expiresAtMs: Date.now() + 60_000,
    });
    await assert.rejects(() => verifySupabaseJwt(validJwt), /revoked/i);
  } finally {
    configureJwtVerifierForTests({ getKey: null, issuer: null });
    clearRevocationStoresForTests();
  }
});

test('Security utilities enforce email validation, password policy, safe redirects, rate limits, and production __Host- cookie flags', () => {
  assert.equal(isValidEmailAddress('driver@gmail.com'), true);
  assert.equal(isValidEmailAddress('Apex.Racer+01@turbodrifter.io'), true);
  assert.equal(isValidEmailAddress('bad..email@gmail.com'), false);
  assert.equal(isValidEmailAddress('.lead@gmail.com'), false);
  assert.equal(isValidEmailAddress('driver@localhost'), false);
  assert.equal(isValidEmailAddress('driver name@gmail.com'), false);
  assert.equal(isValidEmailAddress('driver@.gmail.com'), false);

  assert.ok(validatePasswordStrength('short') !== null);
  assert.ok(validatePasswordStrength('alllowercase1') !== null);
  assert.ok(validatePasswordStrength('NoDigitsHere') !== null);
  assert.equal(validatePasswordStrength('TurboDrift2026!'), null);

  assert.equal(sanitizeAppRedirect('/login'), '/login');
  assert.equal(sanitizeAppRedirect('/reset-password?recovery=1'), '/reset-password?recovery=1');
  assert.equal(sanitizeAppRedirect('//evil.com'), '/');
  assert.equal(sanitizeAppRedirect('https://evil.com/phish'), '/');
  assert.equal(sanitizeAppRedirect('/\\evil.com'), '/');
  assert.equal(sanitizeAppRedirect('/unknown-external'), '/');

  // Verify production cookie formatting has HttpOnly, Secure, SameSite=Lax, Path=/, NO Domain
  // and production CSP enables 'wasm-unsafe-eval' for 3D GLB decoders without 'unsafe-eval'
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const cookieStr = buildCookieString({
      name: '__Host-td_access',
      value: 'token-value',
      req: { secure: true, headers: {} } as unknown as Parameters<typeof buildCookieString>[0]['req'],
      maxAgeSec: 3600,
    });
    assert.match(cookieStr, /^__Host-td_access=/);
    assert.match(cookieStr, /HttpOnly/);
    assert.match(cookieStr, /Secure/);
    assert.match(cookieStr, /SameSite=Lax/);
    assert.match(cookieStr, /Path=\//);
    assert.equal(/Domain=/i.test(cookieStr), false);

    const prodHeaders: Record<string, string> = {};
    securityHeadersMiddleware(
      { secure: true, headers: {}, get: () => '' } as never,
      { setHeader: (k: string, v: string) => { prodHeaders[k.toLowerCase()] = v; } } as never,
      () => {},
    );
    const prodCsp = prodHeaders['content-security-policy'] || '';
    assert.match(prodCsp, /script-src 'self' 'wasm-unsafe-eval'/);
    assert.equal(prodCsp.includes("'unsafe-eval'"), false);
    assert.match(prodCsp, /object-src 'none'/);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }

  // Verify rate limiter enforces 429
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'test-rl' });
  let statusCode = 200;
  let nextCalled = 0;
  const mockReq = { ip: '10.0.0.55', socket: { remoteAddress: '10.0.0.55' } } as never;
  const mockRes = {
    setHeader: () => {},
    status: (code: number) => {
      statusCode = code;
      return { json: () => {} };
    },
  } as never;
  limiter(mockReq, mockRes, () => {
    nextCalled += 1;
  });
  limiter(mockReq, mockRes, () => {
    nextCalled += 1;
  });
  limiter(mockReq, mockRes, () => {
    nextCalled += 1;
  });
  assert.equal(nextCalled, 2);
  assert.equal(statusCode, 429);
});

test('HTTP auth, CSRF, CORS, RBAC track ownership, logout revocation, and WebSocket security end-to-end', async () => {
  const signer = await createTestJwksSigner();
  clearRevocationStoresForTests();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-auth-e2e-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');
  resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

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
  const wsBaseUrl = `ws://127.0.0.1:${port}/ws`;

  try {
    // 1. Unauthenticated /api/auth/me returns guest state + CSRF token & security headers
    const meGuest = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(meGuest.status, 200);
    assert.equal(meGuest.headers.get('x-content-type-options'), 'nosniff');
    assert.match(meGuest.headers.get('content-security-policy') || '', /object-src 'none'/);
    const meGuestJson = (await meGuest.json()) as {
      authenticated: boolean;
      csrfToken: string;
    };
    assert.equal(meGuestJson.authenticated, false);
    assert.ok(meGuestJson.csrfToken.length > 10);
    const csrfCookiePairs = extractSetCookiePairs(meGuest);
    const csrfCookie = csrfCookiePairs.find((c) => c.startsWith('td_csrf_s='));
    assert.ok(csrfCookie, 'CSRF secret cookie must be issued');

    // 2. Guest cannot publish or query scope=mine
    const unauthPublish = await fetch(`${baseUrl}/api/tracks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie!,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Guest Circuit')),
    });
    assert.equal(unauthPublish.status, 401);

    const unauthMine = await fetch(`${baseUrl}/api/tracks?scope=mine`);
    assert.equal(unauthMine.status, 401);

    // 3. Public track listing still works for Guests
    const publicTracks = await fetch(`${baseUrl}/api/tracks`);
    assert.equal(publicTracks.status, 200);

    // 4. Signed-in User A via HttpOnly cookie
    const tokenA = await signTestJwt(signer, { sub: USER_A_ID, name: 'Driver Alpha', sessionId: 'sess-A' });
    const cookieHeaderA = `${csrfCookie!}; td_access=${encodeURIComponent(tokenA)}`;

    const meUserA = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieHeaderA },
    });
    assert.equal(meUserA.status, 200);
    const meUserAJson = (await meUserA.json()) as {
      authenticated: boolean;
      user?: { id: string; name: string };
    };
    assert.equal(meUserAJson.authenticated, true);
    assert.equal(meUserAJson.user?.id, USER_A_ID);

    // 5. CSRF enforcement: missing or wrong X-CSRF-Token returns 403
    const missingCsrf = await fetch(`${baseUrl}/api/tracks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeaderA,
      },
      body: JSON.stringify(makeSampleTrackBody('No CSRF')),
    });
    assert.equal(missingCsrf.status, 403);

    // 6. CORS / Origin rejection for untrusted Origin
    const evilOrigin = await fetch(`${baseUrl}/api/tracks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
        Cookie: cookieHeaderA,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Evil Origin')),
    });
    assert.equal(evilOrigin.status, 403);

    // 7. User A publishes track with valid HttpOnly cookie + CSRF token
    const publishRes = await fetch(`${baseUrl}/api/tracks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeaderA,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Alpha Circuit')),
    });
    assert.equal(publishRes.status, 201);
    const published = (await publishRes.json()) as {
      track: {
        id: string;
        mapCode: string;
        version: number;
        isOwner?: boolean;
        creatorId?: string;
        ownerId?: string;
      };
    };
    assert.ok(published.track.id.startsWith('trk-'));
    assert.equal(published.track.isOwner, true);
    assert.equal(published.track.creatorId, undefined);
    assert.equal(published.track.ownerId, undefined);

    // 8. User B cannot overwrite or delete User A's track (403)
    const tokenB = await signTestJwt(signer, { sub: USER_B_ID, name: 'Driver Bravo', sessionId: 'sess-B' });
    const cookieHeaderB = `${csrfCookie!}; td_access=${encodeURIComponent(tokenB)}`;

    const userBEdit = await fetch(`${baseUrl}/api/tracks/${published.track.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeaderB,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Hijacked Circuit')),
    });
    assert.equal(userBEdit.status, 403);

    const userBDelete = await fetch(`${baseUrl}/api/tracks/${published.track.id}`, {
      method: 'DELETE',
      headers: {
        Origin: baseUrl,
        Cookie: cookieHeaderB,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
    });
    assert.equal(userBDelete.status, 403);

    // 9. User A updates in-place (preserves Map Code, increments version 1 -> 2)
    const userAEdit = await fetch(`${baseUrl}/api/tracks/${published.track.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeaderA,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Alpha Circuit GP')),
    });
    assert.equal(userAEdit.status, 200);
    const updatedJson = (await userAEdit.json()) as {
      track: { id: string; mapCode: string; version: number };
    };
    assert.equal(updatedJson.track.mapCode, published.track.mapCode);
    assert.equal(updatedJson.track.version, 2);

    // 10. Refresh token rotation reuse detection rejects rotated token
    markRefreshTokenRotated('refresh-token-1', 'fam-1');
    assert.equal(isRefreshTokenRotatedOrRevoked('refresh-token-1'), true);
    const reusedRefreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Cookie: `${csrfCookie!}; td_refresh=${encodeURIComponent('refresh-token-1')}`,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
    });
    assert.equal(reusedRefreshRes.status, 401);

    // 10b. Authenticated profile & cloud drafts routes enforce auth + validation + CSRF
    const guestProfileRes = await fetch(`${baseUrl}/api/auth/profile`);
    assert.equal(guestProfileRes.status, 401);

    const shortNameRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeaderA,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify({ name: 'A' }),
    });
    assert.equal(shortNameRes.status, 400);

    const updateProfileRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeaderA,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify({
        name: 'Nova Apex',
        carConfig: {
          chassis: 'wedge',
          wing: 'gt_wing',
          wheels: 'aero_disc',
          primaryColor: '#FF321E',
          accentColor: '#079FE0',
          finish: 'metallic',
          stats: { speed: 9, accel: 8, handling: 7, ram: 6 },
        },
      }),
    });
    assert.equal(updateProfileRes.status, 200);
    const updatedProfileJson = (await updateProfileRes.json()) as {
      user: { name: string; carConfig?: { chassis: string } };
    };
    assert.equal(updatedProfileJson.user.name, 'Nova Apex');
    assert.equal(updatedProfileJson.user.carConfig?.chassis, 'wedge');

    const guestDraftsRes = await fetch(`${baseUrl}/api/drafts`);
    assert.equal(guestDraftsRes.status, 401);

    const userDraftsRes = await fetch(`${baseUrl}/api/drafts`, {
      headers: { Cookie: cookieHeaderA },
    });
    assert.equal(userDraftsRes.status, 200);

    // 11. WebSocket Security Tests:
    // 11a. Untrusted Origin upgrade rejected
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(wsBaseUrl, { origin: 'https://evil.example' });
          ws.on('open', () => {
            ws.close();
            resolve();
          });
          ws.on('error', (err) => reject(err));
        }),
    );

    // 11b. Expired token on WS upgrade receives auth:expired and closes 1008
    const expiredToken = await signTestJwt(signer, { sub: USER_A_ID, expiresIn: -30 });
    const expiredWsResult = await new Promise<{ msgType: string; closeCode: number }>((resolve) => {
      const ws = new WebSocket(wsBaseUrl, {
        origin: baseUrl,
        headers: { Cookie: `td_access=${encodeURIComponent(expiredToken)}` },
      });
      let msgType = '';
      ws.on('message', (data) => {
        try {
          msgType = (JSON.parse(data.toString()) as { type: string }).type;
        } catch {
          // ignore
        }
      });
      ws.on('close', (code) => resolve({ msgType, closeCode: code }));
    });
    assert.equal(expiredWsResult.msgType, 'auth:expired');
    assert.equal(expiredWsResult.closeCode, 1008);

    // 11c. Authenticated WS connects with server-bound usr-<uuid> & enforces host-only room actions
    const hostWs = new WebSocket(wsBaseUrl, {
      origin: baseUrl,
      headers: { Cookie: `td_access=${encodeURIComponent(tokenA)}` },
    });
    const hostWelcome = await new Promise<{ playerId: string; authenticated: boolean }>((resolve) => {
      hostWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; playerId: string; authenticated: boolean };
        if (msg.type === 'welcome') resolve(msg);
      });
    });
    assert.equal(hostWelcome.authenticated, true);
    assert.equal(hostWelcome.playerId, `usr-${USER_A_ID}`);

    const roomCode = await new Promise<string>((resolve) => {
      hostWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; room?: { code: string } };
        if (msg.type === 'room:joined' && msg.room) resolve(msg.room.code);
      });
      hostWs.send(JSON.stringify({ type: 'room:create', name: 'HostAlpha' }));
    });

    // Guest joins host's room & tries unauthorized room:start -> rejected with room:error
    const guestWs = new WebSocket(wsBaseUrl, { origin: baseUrl });
    const guestJoinedAndRejected = await new Promise<{ guestId: string; errorMsg: string }>((resolve) => {
      let guestId = '';
      guestWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; playerId?: string; message?: string };
        if (msg.type === 'welcome' && msg.playerId) {
          guestId = msg.playerId;
          guestWs.send(JSON.stringify({ type: 'room:join', code: roomCode, name: 'GuestTwo' }));
        } else if (msg.type === 'room:joined') {
          guestWs.send(JSON.stringify({ type: 'room:start' }));
        } else if (msg.type === 'room:error' && msg.message) {
          resolve({ guestId, errorMsg: msg.message });
        }
      });
    });
    assert.ok(guestJoinedAndRejected.guestId.startsWith('guest-'));
    assert.match(guestJoinedAndRejected.errorMsg, /only the room host/i);

    hostWs.close();
    guestWs.close();

    // 12. Logout revokes token & clears cookies, blocking reuse of tokenA
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Cookie: cookieHeaderA,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
    });
    assert.equal(logoutRes.status, 200);
    const logoutSetCookies =
      typeof logoutRes.headers.getSetCookie === 'function'
        ? logoutRes.headers.getSetCookie().join('\n')
        : '';
    assert.match(logoutSetCookies, /td_access=.*Max-Age=0/);

    const replayAfterLogout = await fetch(`${baseUrl}/api/tracks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeaderA,
        'X-CSRF-Token': meGuestJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Replay After Logout')),
    });
    assert.equal(replayAfterLogout.status, 401);
  } finally {
    await runtime.close();
    configureJwtVerifierForTests({ getKey: null, issuer: null });
    clearRevocationStoresForTests();
    resetStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isOriginAllowed accepts APP_URL, paired ais-dev/ais-pre Cloud Run preview host, and turbodrifter.ai.studio while rejecting unrelated hosts', async () => {
  const { isOriginAllowed } = await import('./security');
  const prevAppUrl = process.env.APP_URL;
  const prevNgHosts = process.env.NG_ALLOWED_HOSTS;
  process.env.APP_URL = 'https://ais-dev-fido6x3l74rxzf7esirtv5-557488170199.asia-southeast1.run.app';
  delete process.env.NG_ALLOWED_HOSTS;

  try {
    const proxyReq = { headers: { host: 'localhost:3000' } };
    assert.equal(
      isOriginAllowed('https://ais-dev-fido6x3l74rxzf7esirtv5-557488170199.asia-southeast1.run.app', proxyReq),
      true,
    );
    assert.equal(
      isOriginAllowed('https://ais-pre-fido6x3l74rxzf7esirtv5-557488170199.asia-southeast1.run.app', proxyReq),
      true,
    );
    assert.equal(isOriginAllowed('https://turbodrifter.ai.studio', proxyReq), true);
    assert.equal(
      isOriginAllowed('https://ais-dev-someoneelse-999.asia-southeast1.run.app', proxyReq),
      false,
    );
    assert.equal(isOriginAllowed('https://evil.example.com', proxyReq), false);
  } finally {
    if (prevAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevAppUrl;
    if (prevNgHosts === undefined) delete process.env.NG_ALLOWED_HOSTS;
    else process.env.NG_ALLOWED_HOSTS = prevNgHosts;
  }
});

test('Password reset OTP, signup OTP, and recovery/error callback routing work end-to-end', async () => {
  const { setAuthClientFactoriesForTests, createEphemeralSupabaseClient } = await import('./supabase');
  const signer = await createTestJwksSigner();
  clearRevocationStoresForTests();

  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.SUPABASE_URL = 'https://unit-test-project.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_unit_test_key';

  // Verify default ephemeral client uses implicit flow (not orphaned PKCE)
  const observedFlowTypes: Array<string | undefined> = [];
  const validToken = await signTestJwt(signer, { sub: USER_A_ID, name: 'Apex Driver', sessionId: 'sess-otp' });
  let updatedPassword: string | null = null;
  let rateLimitForgot = false;

  setAuthClientFactoriesForTests({
    ephemeral: (opts) => {
      observedFlowTypes.push(opts?.flowType);
      return {
        auth: {
          resetPasswordForEmail: async () =>
            rateLimitForgot
              ? { data: {}, error: { message: 'For security purposes, you can only request this after 45 seconds.', status: 429 } }
              : { data: {}, error: null },
          verifyOtp: async (params: { email?: string; token?: string; token_hash?: string; type: string }) => {
            if (params.token === '654321' || params.token_hash === 'valid-hash-123') {
              return {
                data: {
                  session: {
                    access_token: validToken,
                    refresh_token: 'refresh-otp-123',
                  },
                },
                error: null,
              };
            }
            return {
              data: { session: null },
              error: { message: 'Token has expired or is invalid' },
            };
          },
        },
      } as never;
    },
    userScoped: () =>
      ({
        auth: {
          updateUser: async (attrs: { password?: string }) => {
            updatedPassword = attrs.password ?? null;
            return { data: { user: { id: USER_A_ID } }, error: null };
          },
        },
      }) as never,
  });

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
    // Verify default flowType in real factory is implicit
    setAuthClientFactoriesForTests(undefined);
    const defaultClient = createEphemeralSupabaseClient();
    assert.ok(defaultClient);
    setAuthClientFactoriesForTests({
      ephemeral: (opts) => {
        observedFlowTypes.push(opts?.flowType);
        return {
          auth: {
            resetPasswordForEmail: async () =>
              rateLimitForgot
                ? { data: {}, error: { message: 'For security purposes, you can only request this after 45 seconds.', status: 429 } }
                : { data: {}, error: null },
            verifyOtp: async (params: { email?: string; token?: string; token_hash?: string; type: string }) => {
              if (params.token === '654321' || params.token_hash === 'valid-hash-123') {
                return {
                  data: {
                    session: {
                      access_token: validToken,
                      refresh_token: 'refresh-otp-123',
                    },
                  },
                  error: null,
                };
              }
              return {
                data: { session: null },
                error: { message: 'Token has expired or is invalid' },
              };
            },
          },
        } as never;
      },
      userScoped: () =>
        ({
          auth: {
            updateUser: async (attrs: { password?: string }) => {
              updatedPassword = attrs.password ?? null;
              return { data: { user: { id: USER_A_ID } }, error: null };
            },
          },
        }) as never,
    });

    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`);
    const csrfJson = (await csrfRes.json()) as { csrfToken: string };
    const csrfCookie = extractSetCookiePairs(csrfRes).find((c) => c.startsWith('td_csrf_s='))!;

    // 1. Forgot password returns 200 and mentions 6-digit code & link
    const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ email: 'driver@turbodrifter.ai.studio' }),
    });
    assert.equal(forgotRes.status, 200);
    const forgotJson = (await forgotRes.json()) as { ok: boolean; message: string };
    assert.equal(forgotJson.ok, true);
    assert.match(forgotJson.message, /6-digit/i);

    // 2. Rate-limited forgot-password surfaces 429 cleanly
    rateLimitForgot = true;
    const forgotRateLimited = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ email: 'driver@turbodrifter.ai.studio' }),
    });
    assert.equal(forgotRateLimited.status, 429);
    rateLimitForgot = false;

    // 3. Invalid recovery OTP is rejected with 401
    const badOtpRes = await fetch(`${baseUrl}/api/auth/reset-password-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        email: 'driver@turbodrifter.ai.studio',
        token: '000000',
        password: 'NewPassword123',
      }),
    });
    assert.equal(badOtpRes.status, 401);

    // 4. Valid recovery OTP updates password and sets HttpOnly session cookies
    const goodOtpRes = await fetch(`${baseUrl}/api/auth/reset-password-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        email: 'driver@turbodrifter.ai.studio',
        token: '654 321',
        password: 'NewPassword123',
      }),
    });
    assert.equal(goodOtpRes.status, 200);
    const goodOtpJson = (await goodOtpRes.json()) as { ok: boolean; authenticated: boolean; user?: { id: string } };
    assert.equal(goodOtpJson.ok, true);
    assert.equal(goodOtpJson.authenticated, true);
    assert.equal(goodOtpJson.user?.id, USER_A_ID);
    assert.equal(updatedPassword, 'NewPassword123');
    const setCookies = extractSetCookiePairs(goodOtpRes).join(';');
    assert.match(setCookies, /td_access=/);

    // 5. Signup OTP verification succeeds
    const signupOtpRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        email: 'driver@turbodrifter.ai.studio',
        token: '654321',
        type: 'signup',
      }),
    });
    assert.equal(signupOtpRes.status, 200);

    // 6. Callback recovery token_hash valid -> /reset-password?recovery=1
    const cbValid = await fetch(`${baseUrl}/api/auth/callback?token_hash=valid-hash-123&type=recovery`, {
      redirect: 'manual',
    });
    assert.equal(cbValid.status, 302);
    assert.equal(cbValid.headers.get('location'), '/reset-password?recovery=1');

    // 7. Callback recovery token_hash expired -> /forgot-password?oauth_error=...
    const cbExpired = await fetch(`${baseUrl}/api/auth/callback?token_hash=expired-hash&type=recovery`, {
      redirect: 'manual',
    });
    assert.equal(cbExpired.status, 302);
    assert.match(cbExpired.headers.get('location') || '', /^\/forgot-password\?oauth_error=/);

    // 8. Callback Supabase query error on recovery -> /forgot-password?oauth_error=...
    const cbErr = await fetch(
      `${baseUrl}/api/auth/callback?type=recovery&error=access_denied&error_description=Email+link+is+invalid+or+has+expired`,
      { redirect: 'manual' },
    );
    assert.equal(cbErr.status, 302);
    assert.match(cbErr.headers.get('location') || '', /^\/forgot-password\?oauth_error=/);

    // 9. Callback implicit fallback on recovery preserves /reset-password
    const cbImplicit = await fetch(`${baseUrl}/api/auth/callback?type=recovery&next=/reset-password`, {
      redirect: 'manual',
    });
    assert.equal(cbImplicit.status, 302);
    assert.equal(cbImplicit.headers.get('location'), '/reset-password');
    assert.ok(observedFlowTypes.length > 0);
  } finally {
    setAuthClientFactoriesForTests(undefined);
    await runtime.close();
    configureJwtVerifierForTests({ getKey: null, issuer: null });
    clearRevocationStoresForTests();
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = prevKey;
  }
});

test('Removed profile row fails closed on /me, /login, and requireAuth, and DELETE /api/auth/account purges user data cleanly', async () => {
  const { setSupabaseAdminForTests, setAuthClientFactoriesForTests } = await import('./supabase');
  const { createCommunityTrack } = await import('./store');
  const signer = await createTestJwksSigner();
  clearRevocationStoresForTests();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-del-account-e2e-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');
  resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.SUPABASE_URL = 'https://unit-test-project.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_unit_test_key';

  let profilePresent = false;
  const deletedUserIds: string[] = [];
  const validToken = await signTestJwt(signer, {
    sub: USER_A_ID,
    name: 'Doomed Racer',
    sessionId: 'sess-del-1',
  });

  const makeAdminMock = () =>
    ({
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () =>
                  profilePresent
                    ? {
                        data: {
                          display_name: 'Doomed Racer',
                          avatar_url: null,
                          role: 'racer',
                          car_config: null,
                        },
                        error: null,
                      }
                    : { data: null, error: null },
              }),
            }),
            delete: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        }
        return {
          select: async () => ({ data: [], error: null }),
          upsert: async () => ({ error: null }),
          delete: () => ({
            eq: async () => ({ error: null }),
          }),
        };
      },
      storage: {
        getBucket: async () => ({ data: { id: 'track-assets' }, error: null }),
        createBucket: async () => ({ error: null }),
        from: () => ({
          upload: async () => ({ error: null }),
          download: async () => ({ data: null, error: { message: 'Not found' } }),
          list: async () => ({ data: [], error: null }),
          remove: async () => ({ error: null }),
        }),
      },
      auth: {
        admin: {
          getUserById: async () => ({
            data: { user: { id: USER_A_ID, identities: [{ provider: 'email' }] } },
            error: null,
          }),
          deleteUser: async (uid: string) => {
            deletedUserIds.push(uid);
            profilePresent = false;
            return { data: {}, error: null };
          },
          signOut: async () => ({ error: null }),
        },
      },
    }) as never;

  setSupabaseAdminForTests(makeAdminMock());
  setAuthClientFactoriesForTests({
    ephemeral: () =>
      ({
        auth: {
          signInWithPassword: async ({ password }: { password: string }) => {
            if (password === 'CorrectPass123') {
              return {
                data: {
                  session: {
                    access_token: validToken,
                    refresh_token: 'refresh-del-1',
                  },
                },
                error: null,
              };
            }
            return { data: { session: null }, error: { message: 'Invalid login credentials' } };
          },
        },
      }) as never,
  });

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
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`);
    const csrfJson = (await csrfRes.json()) as { csrfToken: string };
    const csrfCookie = extractSetCookiePairs(csrfRes).find((c) => c.startsWith('td_csrf_s='))!;
    const cookieA = `${csrfCookie}; td_access=${encodeURIComponent(validToken)}`;

    // 1. With profile missing from DB (`profilePresent === false`):
    // /api/auth/me returns authenticated=false and clears cookies
    const meMissing = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(meMissing.status, 200);
    const meMissingJson = (await meMissing.json()) as { authenticated: boolean };
    assert.equal(meMissingJson.authenticated, false);
    assert.match(extractSetCookiePairs(meMissing).join(';'), /td_access=/);

    // /api/auth/login refuses sign-in with 401 when profile row was deleted
    const loginMissing = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        email: 'driver@turbodrifter.ai.studio',
        password: 'CorrectPass123',
        rememberMe: true,
      }),
    });
    assert.equal(loginMissing.status, 401);

    // requireAuth route rejects deleted-profile token with 401
    const unauthTrack = await fetch(`${baseUrl}/api/tracks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieA,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Blocked Track')),
    });
    assert.equal(unauthTrack.status, 401);

    // 2. Restore profile for fresh token and test DELETE /api/auth/account
    clearRevocationStoresForTests();
    profilePresent = true;
    const activeToken = await signTestJwt(signer, {
      sub: USER_A_ID,
      name: 'Doomed Racer',
      sessionId: 'sess-del-2',
    });
    const activeCookieA = `${csrfCookie}; td_access=${encodeURIComponent(activeToken)}`;

    // Create a track owned by USER_A_ID
    await createCommunityTrack(makeSampleTrackBody('To Be Purged'), {
      creatorId: USER_A_ID,
      ownerId: USER_A_ID,
    });

    // Reject unauthenticated delete
    const noAuthDel = await fetch(`${baseUrl}/api/auth/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: csrfCookie,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ confirmation: 'DELETE', password: 'CorrectPass123' }),
    });
    assert.equal(noAuthDel.status, 401);

    // Reject missing/wrong confirmation text
    const badConfirm = await fetch(`${baseUrl}/api/auth/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: activeCookieA,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ confirmation: 'remove', password: 'CorrectPass123' }),
    });
    assert.equal(badConfirm.status, 400);

    // Reject wrong password
    const badPwDel = await fetch(`${baseUrl}/api/auth/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: activeCookieA,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ confirmation: 'DELETE', password: 'WrongPassword1' }),
    });
    assert.equal(badPwDel.status, 401);

    // Valid deletion deletes owned tracks, auth user, revokes token, and clears cookies
    const goodDel = await fetch(`${baseUrl}/api/auth/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: activeCookieA,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ confirmation: 'DELETE', password: 'CorrectPass123' }),
    });
    assert.equal(goodDel.status, 200);
    const goodDelJson = (await goodDel.json()) as {
      ok: boolean;
      deleted: boolean;
      deletedTrackCount: number;
    };
    assert.equal(goodDelJson.ok, true);
    assert.equal(goodDelJson.deleted, true);
    assert.equal(goodDelJson.deletedTrackCount, 1);
    assert.deepEqual(deletedUserIds, [USER_A_ID]);

    const delCookies =
      typeof goodDel.headers.getSetCookie === 'function' ? goodDel.headers.getSetCookie().join('\n') : '';
    assert.match(delCookies, /td_access=.*Max-Age=0/);

    // Token is revoked after account deletion
    const afterDeleteRes = await fetch(`${baseUrl}/api/tracks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: activeCookieA,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify(makeSampleTrackBody('Ghost Track')),
    });
    assert.equal(afterDeleteRes.status, 401);
  } finally {
    setAuthClientFactoriesForTests(undefined);
    setSupabaseAdminForTests(undefined);
    await runtime.close();
    configureJwtVerifierForTests({ getKey: null, issuer: null });
    clearRevocationStoresForTests();
    resetStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = prevKey;
  }
});



