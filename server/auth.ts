import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  isRefreshTokenRotatedOrRevoked,
  markRefreshTokenRotated,
  revokeTokenAndSession,
  verifySupabaseJwt,
  type VerifiedJwtClaims,
} from './jwt';
import {
  appendSetCookie,
  buildCookieString,
  getServerSigningSecret,
  isHttpsRequest,
  isProductionRuntime,
  parseCookieHeader,
  safeEqual,
} from './security';
import { createEphemeralSupabaseClient, getSupabaseAdmin, isSupabaseConfigured } from './supabase';
import type { AuthUser, UserRole, VehicleConfig } from '../src/shared/types';

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser | null;
  accessToken?: string | null;
  authFailureReason?: string | null;
}

const ACCESS_COOKIE_PROD = '__Host-td_access';
const ACCESS_COOKIE_DEV = 'td_access';
const REFRESH_COOKIE_PROD = '__Host-td_refresh';
const REFRESH_COOKIE_DEV = 'td_refresh';
const PKCE_COOKIE_PROD = '__Host-td_pkce';
const PKCE_COOKIE_DEV = 'td_pkce';

function getCookieNames(req: Pick<Request, 'secure' | 'headers' | 'get'>) {
  const useHostPrefix = isProductionRuntime() && isHttpsRequest(req);
  return {
    access: useHostPrefix ? ACCESS_COOKIE_PROD : ACCESS_COOKIE_DEV,
    refresh: useHostPrefix ? REFRESH_COOKIE_PROD : REFRESH_COOKIE_DEV,
    pkce: useHostPrefix ? PKCE_COOKIE_PROD : PKCE_COOKIE_DEV,
  };
}

export function readAuthCookies(req: Pick<Request, 'headers'>): {
  accessToken: string | null;
  refreshToken: string | null;
  pkcePayload: string | null;
} {
  const cookies = parseCookieHeader(req.headers.cookie);
  const accessToken = cookies[ACCESS_COOKIE_PROD] || cookies[ACCESS_COOKIE_DEV] || null;
  const refreshToken = cookies[REFRESH_COOKIE_PROD] || cookies[REFRESH_COOKIE_DEV] || null;
  const pkcePayload = cookies[PKCE_COOKIE_PROD] || cookies[PKCE_COOKIE_DEV] || null;
  return { accessToken, refreshToken, pkcePayload };
}

export function setSessionCookies(
  req: Request,
  res: Response,
  options: {
    accessToken: string;
    refreshToken: string;
    accessMaxAgeSec?: number;
    rememberMe?: boolean;
  },
): void {
  const names = getCookieNames(req);
  const remember = options.rememberMe !== false;
  const accessMaxAge =
    typeof options.accessMaxAgeSec === 'number' && options.accessMaxAgeSec > 0
      ? Math.min(options.accessMaxAgeSec, 60 * 60 * 4)
      : 60 * 60;

  appendSetCookie(
    res,
    buildCookieString({
      name: names.access,
      value: options.accessToken,
      req,
      maxAgeSec: remember ? accessMaxAge : undefined,
    }),
  );

  appendSetCookie(
    res,
    buildCookieString({
      name: names.refresh,
      value: options.refreshToken,
      req,
      maxAgeSec: remember ? 60 * 60 * 24 * 30 : undefined,
    }),
  );
}

export function clearSessionCookies(req: Request, res: Response): void {
  for (const name of [
    ACCESS_COOKIE_PROD,
    ACCESS_COOKIE_DEV,
    REFRESH_COOKIE_PROD,
    REFRESH_COOKIE_DEV,
    PKCE_COOKIE_PROD,
    PKCE_COOKIE_DEV,
  ]) {
    appendSetCookie(
      res,
      buildCookieString({
        name,
        value: '',
        req,
        clear: true,
      }),
    );
  }
}

export function setPkceCookie(req: Request, res: Response, payload: { state: string; verifier: string; next: string }): void {
  const names = getCookieNames(req);
  const json = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getServerSigningSecret())
    .update(`pkce:${json}`)
    .digest('base64url');
  appendSetCookie(
    res,
    buildCookieString({
      name: names.pkce,
      value: `${json}.${sig}`,
      req,
      maxAgeSec: 600,
    }),
  );
}

export function readAndVerifyPkceCookie(
  req: Request,
): { state: string; verifier: string; next: string } | null {
  const { pkcePayload } = readAuthCookies(req);
  if (!pkcePayload) return null;
  const dot = pkcePayload.indexOf('.');
  if (dot <= 0) return null;
  const json = pkcePayload.slice(0, dot);
  const sig = pkcePayload.slice(dot + 1);
  const expected = crypto
    .createHmac('sha256', getServerSigningSecret())
    .update(`pkce:${json}`)
    .digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(json, 'base64url').toString('utf8')) as {
      state?: string;
      verifier?: string;
      next?: string;
    };
    if (typeof parsed.state === 'string' && typeof parsed.verifier === 'string') {
      return {
        state: parsed.state,
        verifier: parsed.verifier,
        next: typeof parsed.next === 'string' ? parsed.next : '/',
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function clearPkceCookie(req: Request, res: Response): void {
  for (const name of [PKCE_COOKIE_PROD, PKCE_COOKIE_DEV]) {
    appendSetCookie(
      res,
      buildCookieString({
        name,
        value: '',
        req,
        clear: true,
      }),
    );
  }
}

function normalizeUserRole(raw: unknown): Exclude<UserRole, 'guest'> {
  if (raw === 'administrator' || raw === 'track_creator' || raw === 'lobby_host' || raw === 'racer') {
    return raw;
  }
  return 'racer';
}

export class RemovedAccountError extends Error {
  constructor(message = 'This account has been removed or no longer exists.') {
    super(message);
    this.name = 'RemovedAccountError';
  }
}

export async function resolveProfileForClaims(
  claims: VerifiedJwtClaims,
  options?: { allowCreateIfMissing?: boolean },
): Promise<AuthUser> {
  const admin = getSupabaseAdmin();
  let role: Exclude<UserRole, 'guest'> = 'racer';
  let displayName = claims.name;
  let avatarUrl = claims.avatarUrl;
  let carConfig: VehicleConfig | null = null;

  if (admin) {
    let profileMissing = false;
    try {
      const { data: existing, error: selectErr } = await admin
        .from('profiles')
        .select('display_name, avatar_url, role, car_config')
        .eq('id', claims.userId)
        .maybeSingle();

      if (!selectErr) {
        if (existing) {
          role = normalizeUserRole(existing.role);
          if (typeof existing.display_name === 'string' && existing.display_name.trim()) {
            displayName = existing.display_name.trim();
          }
          if (typeof existing.avatar_url === 'string' && existing.avatar_url) {
            avatarUrl = existing.avatar_url;
          }
          if (existing.car_config && typeof existing.car_config === 'object') {
            carConfig = existing.car_config as VehicleConfig;
          }
        } else if (options?.allowCreateIfMissing) {
          await admin.from('profiles').upsert(
            {
              id: claims.userId,
              email: claims.email,
              display_name: claims.name,
              avatar_url: claims.avatarUrl,
              role: 'racer',
            },
            { onConflict: 'id' },
          );
        } else {
          profileMissing = true;
        }
      }
    } catch {
      // Fall back safely only if profiles table itself is not migrated yet
    }

    if (profileMissing) {
      throw new RemovedAccountError();
    }
  }

  return {
    id: claims.userId,
    email: claims.email,
    name: displayName,
    avatarUrl,
    role,
    emailVerified: claims.emailVerified,
    provider: claims.provider,
    carConfig,
  };
}

export async function updateUserProfileInSupabase(
  userId: string,
  patch: { displayName?: string; carConfig?: VehicleConfig },
): Promise<{ ok: true; displayName?: string; carConfig?: VehicleConfig } | { ok: false; error: string }> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    return { ok: false, error: 'Supabase database is not configured on this server.' };
  }

  const updateData: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  if (patch.displayName !== undefined) {
    updateData.display_name = patch.displayName;
  }
  if (patch.carConfig !== undefined) {
    updateData.car_config = patch.carConfig;
  }

  const { error } = await admin.from('profiles').update(updateData).eq('id', userId);
  if (error) {
    const msg = error.message || '';
    if (error.code === 'PGRST205' || /schema cache|does not exist/i.test(msg)) {
      if (patch.displayName !== undefined) {
        await admin.auth.admin.updateUserById(userId, {
          user_metadata: { full_name: patch.displayName },
        });
      }
      return { ok: true, displayName: patch.displayName, carConfig: patch.carConfig };
    }
    return { ok: false, error: msg || 'Failed to save driver profile.' };
  }
  return { ok: true, displayName: patch.displayName, carConfig: patch.carConfig };
}

export async function rotateRefreshSession(
  req: Request,
  res: Response,
  refreshToken: string,
): Promise<{ ok: true; user: AuthUser; accessToken: string } | { ok: false; error: string }> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: 'Supabase authentication is not configured.' };
  }

  if (isRefreshTokenRotatedOrRevoked(refreshToken)) {
    // Refresh-token reuse detected: revoke token family and clear all session cookies
    await revokeTokenAndSession({ refreshToken });
    clearSessionCookies(req, res);
    return { ok: false, error: 'Refresh token reuse detected. Please sign in again.' };
  }

  const client = createEphemeralSupabaseClient();
  if (!client) {
    return { ok: false, error: 'Authentication service unavailable.' };
  }

  const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data.session || !data.session.access_token || !data.session.refresh_token) {
    await revokeTokenAndSession({ refreshToken });
    clearSessionCookies(req, res);
    return { ok: false, error: 'Session expired or revoked. Please sign in again.' };
  }

  try {
    const claims = await verifySupabaseJwt(data.session.access_token);
    const user = await resolveProfileForClaims(claims);

    // Mark old refresh token as rotated so replay triggers immediate family revocation
    markRefreshTokenRotated(refreshToken, claims.sessionId || claims.userId);
    const expiresInSec = Math.max(60, claims.exp - Math.floor(Date.now() / 1000));
    setSessionCookies(req, res, {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      accessMaxAgeSec: expiresInSec,
      rememberMe: true,
    });

    return { ok: true, user, accessToken: data.session.access_token };
  } catch (err) {
    await revokeTokenAndSession({
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
    });
    clearSessionCookies(req, res);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not verify refreshed session.',
    };
  }
}

export async function resolveAuthFromRequest(
  req: Request,
): Promise<{
  user: AuthUser | null;
  accessToken: string | null;
  failureReason: string | null;
  removedAccount?: boolean;
}> {
  const { accessToken } = readAuthCookies(req);
  if (!accessToken) {
    return { user: null, accessToken: null, failureReason: null };
  }
  try {
    const claims = await verifySupabaseJwt(accessToken);
    const user = await resolveProfileForClaims(claims);
    return { user, accessToken, failureReason: null };
  } catch (err) {
    const isRemoved = err instanceof RemovedAccountError;
    if (isRemoved) {
      const { refreshToken } = readAuthCookies(req);
      await revokeTokenAndSession({ accessToken, refreshToken });
    }
    return {
      user: null,
      accessToken: null,
      failureReason: err instanceof Error ? err.message : 'Invalid or expired session.',
      ...(isRemoved ? { removedAccount: true } : {}),
    };
  }
}

export async function attachOptionalAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const resolved = await resolveAuthFromRequest(req);
  if (resolved.removedAccount) {
    clearSessionCookies(req, res);
  }
  req.authUser = resolved.user;
  req.accessToken = resolved.accessToken;
  req.authFailureReason = resolved.failureReason;
  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const resolved = await resolveAuthFromRequest(req);
  if (!resolved.user) {
    if (resolved.failureReason) {
      clearSessionCookies(req, res);
    }
    res.status(401).json({
      error: resolved.failureReason || 'Authentication required. Please sign in to continue.',
    });
    return;
  }
  req.authUser = resolved.user;
  req.accessToken = resolved.accessToken;
  req.authFailureReason = null;
  next();
}

export function requireRole(...allowedRoles: Array<Exclude<UserRole, 'guest'>>) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.authUser.role !== 'administrator' && !allowedRoles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this action.' });
      return;
    }
    next();
  };
}

export function isRequestAdmin(req: AuthenticatedRequest): boolean {
  return req.authUser?.role === 'administrator';
}
