import crypto from 'crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { getSupabaseAdmin, getSupabaseUrl } from './supabase';

export interface VerifiedJwtClaims {
  userId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
  provider: string;
  sessionId: string | null;
  exp: number;
  iat: number;
  issuer: string;
  payload: JWTPayload;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// In-memory revocation stores (bounded by TTL pruning)
const revokedTokenHashes = new Map<string, number>(); // sha256(token) -> expiresAtMs
const revokedSessionIds = new Map<string, number>(); // session_id -> expiresAtMs
const rotatedRefreshHashes = new Map<string, { familyId: string; expiresAtMs: number }>();

let cachedRemoteJwksUrl = '';
let cachedRemoteJwks: JWTVerifyGetKey | null = null;
let overrideKeyResolverForTests: JWTVerifyGetKey | null = null;
let overrideIssuerForTests: string | null = null;

export function configureJwtVerifierForTests(options: {
  getKey?: JWTVerifyGetKey | null;
  issuer?: string | null;
}): void {
  overrideKeyResolverForTests = options.getKey ?? null;
  overrideIssuerForTests = options.issuer ?? null;
}

export function clearRevocationStoresForTests(): void {
  revokedTokenHashes.clear();
  revokedSessionIds.clear();
  rotatedRefreshHashes.clear();
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function pruneRevocations(now = Date.now()): void {
  for (const [key, exp] of revokedTokenHashes.entries()) {
    if (exp <= now) revokedTokenHashes.delete(key);
  }
  for (const [sid, exp] of revokedSessionIds.entries()) {
    if (exp <= now) revokedSessionIds.delete(sid);
  }
  for (const [rHash, entry] of rotatedRefreshHashes.entries()) {
    if (entry.expiresAtMs <= now) rotatedRefreshHashes.delete(rHash);
  }
}

export async function revokeTokenAndSession(options: {
  accessToken?: string | null;
  refreshToken?: string | null;
  sessionId?: string | null;
  userId?: string | null;
  expiresAtMs?: number;
}): Promise<void> {
  pruneRevocations();
  const fallbackExp = Date.now() + 2 * 60 * 60 * 1000;
  const expMs = options.expiresAtMs && options.expiresAtMs > Date.now() ? options.expiresAtMs : fallbackExp;

  const hashesToPersist: string[] = [];
  if (options.accessToken) {
    const h = hashToken(options.accessToken);
    revokedTokenHashes.set(h, expMs);
    hashesToPersist.push(h);
  }
  if (options.refreshToken) {
    const rh = hashToken(options.refreshToken);
    revokedTokenHashes.set(rh, Date.now() + 30 * 24 * 60 * 60 * 1000);
    hashesToPersist.push(rh);
  }
  if (options.sessionId) {
    revokedSessionIds.set(options.sessionId, expMs);
  }

  const admin = getSupabaseAdmin();
  if (admin && hashesToPersist.length > 0) {
    const rows = hashesToPersist.map((tokenHash) => ({
      token_hash: tokenHash,
      user_id: options.userId ?? null,
      expires_at: new Date(expMs).toISOString(),
    }));
    try {
      await admin.from('revoked_sessions').upsert(rows, { onConflict: 'token_hash' });
    } catch {
      // Ignore if table is not yet migrated in local/preview environment
    }
  }
}

export function markRefreshTokenRotated(refreshToken: string, familyId: string): void {
  pruneRevocations();
  rotatedRefreshHashes.set(hashToken(refreshToken), {
    familyId,
    expiresAtMs: Date.now() + 30 * 24 * 60 * 60 * 1000,
  });
}

export function isRefreshTokenRotatedOrRevoked(refreshToken: string): boolean {
  pruneRevocations();
  const h = hashToken(refreshToken);
  return revokedTokenHashes.has(h) || rotatedRefreshHashes.has(h);
}

export async function isTokenRevoked(token: string, sessionId?: string | null): Promise<boolean> {
  pruneRevocations();
  const h = hashToken(token);
  if (revokedTokenHashes.has(h)) return true;
  if (sessionId && revokedSessionIds.has(sessionId)) return true;

  const admin = getSupabaseAdmin();
  if (admin) {
    try {
      const { data } = await admin
        .from('revoked_sessions')
        .select('token_hash')
        .eq('token_hash', h)
        .maybeSingle();
      if (data) {
        revokedTokenHashes.set(h, Date.now() + 60 * 60 * 1000);
        return true;
      }
    } catch {
      // Ignore if table not yet migrated in preview
    }
  }
  return false;
}

export function getExpectedIssuer(): string {
  if (overrideIssuerForTests) return overrideIssuerForTests;
  const explicit = process.env.SUPABASE_JWT_ISSUER?.trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  const url = getSupabaseUrl();
  return url ? `${url}/auth/v1` : '';
}

function getJwksResolver(): JWTVerifyGetKey | null {
  if (overrideKeyResolverForTests) return overrideKeyResolverForTests;
  const supabaseUrl = getSupabaseUrl();
  if (!supabaseUrl) return null;
  const jwksEndpoint = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
  if (!cachedRemoteJwks || cachedRemoteJwksUrl !== jwksEndpoint) {
    cachedRemoteJwksUrl = jwksEndpoint;
    cachedRemoteJwks = createRemoteJWKSet(new URL(jwksEndpoint));
  }
  return cachedRemoteJwks;
}

export async function verifySupabaseJwt(token: string): Promise<VerifiedJwtClaims> {
  if (!token || typeof token !== 'string' || token.split('.').length !== 3) {
    throw new Error('Malformed JWT token.');
  }

  const expectedIssuer = getExpectedIssuer();
  if (!expectedIssuer) {
    throw new Error('Supabase JWT issuer is not configured.');
  }

  let verifiedPayload: JWTPayload | null = null;
  const jwks = getJwksResolver();

  if (jwks) {
    try {
      const result = await jwtVerify(token, jwks, {
        issuer: expectedIssuer,
        audience: 'authenticated',
        clockTolerance: 5,
      });
      verifiedPayload = result.payload;
    } catch (jwksErr) {
      // Optional HS256 fallback ONLY when SUPABASE_JWT_SECRET is explicitly set on backend
      const hsSecret = process.env.SUPABASE_JWT_SECRET?.trim();
      if (!hsSecret) {
        throw jwksErr;
      }
      const result = await jwtVerify(token, new TextEncoder().encode(hsSecret), {
        algorithms: ['HS256'],
        issuer: expectedIssuer,
        audience: 'authenticated',
        clockTolerance: 5,
      });
      verifiedPayload = result.payload;
    }
  } else {
    const hsSecret = process.env.SUPABASE_JWT_SECRET?.trim();
    if (!hsSecret) {
      throw new Error('No JWT verification key source configured.');
    }
    const result = await jwtVerify(token, new TextEncoder().encode(hsSecret), {
      algorithms: ['HS256'],
      issuer: expectedIssuer,
      audience: 'authenticated',
      clockTolerance: 5,
    });
    verifiedPayload = result.payload;
  }

  const sub = typeof verifiedPayload.sub === 'string' ? verifiedPayload.sub : '';
  if (!UUID_REGEX.test(sub)) {
    throw new Error('JWT missing valid Supabase user UUID.');
  }

  const exp = typeof verifiedPayload.exp === 'number' ? verifiedPayload.exp : 0;
  const iat = typeof verifiedPayload.iat === 'number' ? verifiedPayload.iat : 0;
  if (!exp || exp * 1000 <= Date.now()) {
    throw new Error('JWT access token has expired.');
  }

  const sessionId =
    typeof verifiedPayload.session_id === 'string' && verifiedPayload.session_id
      ? verifiedPayload.session_id
      : null;

  if (await isTokenRevoked(token, sessionId)) {
    throw new Error('Session has been revoked.');
  }

  const userMeta =
    verifiedPayload.user_metadata && typeof verifiedPayload.user_metadata === 'object'
      ? (verifiedPayload.user_metadata as Record<string, unknown>)
      : {};
  const appMeta =
    verifiedPayload.app_metadata && typeof verifiedPayload.app_metadata === 'object'
      ? (verifiedPayload.app_metadata as Record<string, unknown>)
      : {};

  const email = typeof verifiedPayload.email === 'string' ? verifiedPayload.email : '';
  const rawName =
    (typeof userMeta.full_name === 'string' && userMeta.full_name.trim()) ||
    (typeof userMeta.name === 'string' && userMeta.name.trim()) ||
    (email ? email.split('@')[0] : 'Apex Driver');

  const emailVerified = Boolean(
    userMeta.email_verified === true ||
      verifiedPayload.email_confirmed_at ||
      appMeta.provider === 'google',
  );

  return {
    userId: sub,
    email,
    emailVerified,
    name: rawName.slice(0, 36),
    avatarUrl: typeof userMeta.avatar_url === 'string' ? userMeta.avatar_url : null,
    provider: typeof appMeta.provider === 'string' ? appMeta.provider : 'email',
    sessionId,
    exp,
    iat,
    issuer: String(verifiedPayload.iss || expectedIssuer),
    payload: verifiedPayload,
  };
}
