import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { getSupabaseUrl } from './supabase';

const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32).toString('hex');

export function getServerSigningSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_SIGNING_SECRET;
}

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function isHttpsRequest(req: Pick<Request, 'secure' | 'headers' | 'get'>): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function getAllowedOrigins(req?: Pick<Request, 'headers'>): Set<string> {
  const allowed = new Set<string>([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://turbodrifter.ai.studio',
    'https://www.turbodrifter.ai.studio',
  ]);

  const addOriginWithPreviewPair = (originStr: string) => {
    const normalized = originStr.toLowerCase();
    allowed.add(normalized);
    // AI Studio assigns paired dev (`ais-dev-*`) and shared/preview (`ais-pre-*`) Cloud Run URLs
    // to the same applet instance; nginx proxies upgrades to localhost:3000 without x-forwarded-host.
    try {
      const parsed = new URL(normalized);
      if (/^ais-dev-/i.test(parsed.hostname)) {
        allowed.add(`${parsed.protocol}//${parsed.hostname.replace(/^ais-dev-/i, 'ais-pre-')}${parsed.port ? `:${parsed.port}` : ''}`);
      } else if (/^ais-pre-/i.test(parsed.hostname)) {
        allowed.add(`${parsed.protocol}//${parsed.hostname.replace(/^ais-pre-/i, 'ais-dev-')}${parsed.port ? `:${parsed.port}` : ''}`);
      }
    } catch {
      // ignore invalid URL
    }
  };

  const addUrlOrigin = (raw: string | undefined) => {
    if (!raw) return;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
        addOriginWithPreviewPair(new URL(candidate).origin);
      } catch {
        // ignore invalid origin strings
      }
    }
  };

  addUrlOrigin(process.env.FRONTEND_ORIGIN);
  addUrlOrigin(process.env.APP_BASE_URL);
  addUrlOrigin(process.env.APP_URL);
  addUrlOrigin(process.env.NG_ALLOWED_HOSTS);

  if (req) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (host) {
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      if (proto === 'https' || proto === 'http') {
        addOriginWithPreviewPair(`${proto}://${host}`);
      } else {
        addOriginWithPreviewPair(`https://${host}`);
        addOriginWithPreviewPair(`http://${host}`);
      }
    }
  }

  return allowed;
}

export function isOriginAllowed(originHeader: string | undefined, req?: Pick<Request, 'headers'>): boolean {
  if (!originHeader) return false;
  try {
    const normalized = new URL(originHeader).origin.toLowerCase();
    return getAllowedOrigins(req).has(normalized);
  } catch {
    return false;
  }
}

export function getSafeAppBaseUrl(req?: Request): string {
  const configured =
    process.env.APP_BASE_URL?.trim() ||
    process.env.FRONTEND_ORIGIN?.trim() ||
    process.env.APP_URL?.trim();
  let configuredOrigin = '';
  if (configured) {
    try {
      configuredOrigin = new URL(configured).origin;
    } catch {
      configuredOrigin = '';
    }
  }

  let reqOrigin = '';
  if (req) {
    const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
    if (host) {
      const proto = isHttpsRequest(req) ? 'https' : 'http';
      reqOrigin = `${proto}://${host}`;
    }
  }

  const isLocalConfigured =
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configuredOrigin);
  if (reqOrigin && (!configuredOrigin || isLocalConfigured)) {
    return reqOrigin;
  }
  if (configuredOrigin) {
    return configuredOrigin;
  }
  if (reqOrigin) {
    return reqOrigin;
  }
  return 'http://localhost:3000';
}

const ALLOWED_REDIRECT_PATHS = new Set(['/', '/login', '/register', '/reset-password', '/forgot-password']);

export function sanitizeAppRedirect(rawNext: unknown): string {
  if (typeof rawNext !== 'string') return '/';
  const trimmed = rawNext.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/';
  }
  const qIdx = trimmed.indexOf('?');
  const pathOnly = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
  if (ALLOWED_REDIRECT_PATHS.has(pathOnly)) {
    return trimmed;
  }
  return '/';
}

// --- CORS Middleware (Explicit Origin Allowlist, No Wildcard with Credentials) ---

export function corsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get('origin');
  if (origin) {
    if (isOriginAllowed(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token, X-Requested-With');
    } else if (req.path.startsWith('/api/')) {
      res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
      return;
    }
  }

  if (req.method === 'OPTIONS') {
    res.status(origin && isOriginAllowed(origin, req) ? 204 : 403).end();
    return;
  }
  next();
}

// --- Security Headers & CSP Middleware ---

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  const isProd = isProductionRuntime();
  const isHttps = isHttpsRequest(req);
  const supabaseOrigin = (() => {
    const u = getSupabaseUrl();
    try {
      return u ? new URL(u).origin : '';
    } catch {
      return '';
    }
  })();

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');

  if (isProd && isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }

  // Note: allow Three.js WebAssembly decoders (Meshopt/Draco/KTX2), blob:/data: assets, Google Fonts, and Vite dev inline preamble
  const scriptSrc = isProd
    ? "script-src 'self' 'wasm-unsafe-eval'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
  const connectSources = ["'self'", 'blob:', 'data:', 'ws:', 'wss:', ...(supabaseOrigin ? [supabaseOrigin] : [])].join(' ');
  const imgSources = [
    "'self'",
    'data:',
    'blob:',
    'https://lh3.googleusercontent.com',
    ...(supabaseOrigin ? [supabaseOrigin] : []),
  ].join(' ');
  const frameAncestors = isProd ? "frame-ancestors 'self'" : "frame-ancestors 'self' https://aistudio.google.com https://*.google.com";

  const csp = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    `img-src ${imgSources}`,
    `connect-src ${connectSources}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    frameAncestors,
  ].join('; ');

  res.setHeader('Content-Security-Policy', csp);
  next();
}

// --- CSRF Double-Submit Cookie (HttpOnly secret + HMAC-signed header token) ---

export function getCsrfCookieName(req: Pick<Request, 'secure' | 'headers' | 'get'>): string {
  return isProductionRuntime() && isHttpsRequest(req) ? '__Host-td_csrf_s' : 'td_csrf_s';
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function signCsrfSecret(secret: string): string {
  return crypto.createHmac('sha256', getServerSigningSecret()).update(`csrf:${secret}`).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function appendSetCookie(res: Response, cookieHeader: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieHeader]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieHeader]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieHeader]);
  }
}

export function buildCookieString(options: {
  name: string;
  value: string;
  req: Request;
  maxAgeSec?: number;
  clear?: boolean;
}): string {
  const isProd = isProductionRuntime();
  const isHttps = isHttpsRequest(options.req);
  const parts = [
    `${options.name}=${encodeURIComponent(options.clear ? '' : options.value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isProd || isHttps) {
    // AI Studio iframe preview uses HTTPS; when running inside cross-site preview iframe vs same-site prod:
    // Use SameSite=Lax strictly in production; on non-prod HTTPS (e.g. preview iframe) SameSite=None avoids iframe cookie drop.
    if (!isProd && isHttps) {
      parts.pop(); // remove SameSite=Lax
      parts.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      parts.push('Secure');
    }
  }
  if (options.clear) {
    parts.push('Max-Age=0');
  } else if (typeof options.maxAgeSec === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSec))}`);
  }
  return parts.join('; ');
}

export function getOrIssueCsrfToken(req: Request, res: Response): string {
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieName = getCsrfCookieName(req);
  let secret = cookies[cookieName] || cookies['__Host-td_csrf_s'] || cookies['td_csrf_s'];
  if (!secret || !/^[a-f0-9]{32}$/.test(secret)) {
    secret = crypto.randomBytes(16).toString('hex');
    appendSetCookie(
      res,
      buildCookieString({
        name: cookieName,
        value: secret,
        req,
        maxAgeSec: 60 * 60 * 24 * 7,
      }),
    );
  }
  return `${secret}.${signCsrfSecret(secret)}`;
}

export function verifyCsrfRequest(req: Request): { ok: true } | { ok: false; error: string } {
  // 1. Validate Origin / Referer against allowed origins
  const origin = req.get('origin');
  const referer = req.get('referer');

  if (origin && !isOriginAllowed(origin, req)) {
    return { ok: false, error: 'Cross-origin request rejected.' };
  }
  if (!origin && referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (!isOriginAllowed(refOrigin, req)) {
        return { ok: false, error: 'Cross-origin referer rejected.' };
      }
    } catch {
      return { ok: false, error: 'Invalid referer header.' };
    }
  }

  // 2. Validate double-submit CSRF token against HttpOnly CSRF cookie
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieSecret = cookies[getCsrfCookieName(req)] || cookies['__Host-td_csrf_s'] || cookies['td_csrf_s'];
  const headerToken = req.get('x-csrf-token') || '';

  // Allow direct non-browser test/CLI calls only if neither browser origin nor cookies exist
  if (!origin && !referer && !req.headers.cookie) {
    return { ok: true };
  }

  if (!cookieSecret || !headerToken) {
    return { ok: false, error: 'Missing CSRF token.' };
  }

  const dot = headerToken.indexOf('.');
  if (dot <= 0) {
    return { ok: false, error: 'Invalid CSRF token format.' };
  }
  const secretPart = headerToken.slice(0, dot);
  const sigPart = headerToken.slice(dot + 1);
  if (!safeEqual(secretPart, cookieSecret)) {
    return { ok: false, error: 'CSRF token mismatch.' };
  }
  const expectedSig = signCsrfSecret(cookieSecret);
  if (!safeEqual(sigPart, expectedSig)) {
    return { ok: false, error: 'Invalid CSRF signature.' };
  }
  return { ok: true };
}

export function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  // /api/auth/exchange can bootstrap from callback before CSRF token if needed, still validate origin!
  const result = verifyCsrfRequest(req);
  if (!result.ok) {
    res.status(403).json({ error: result.error });
    return;
  }
  next();
}

// --- Sliding-Window Rate Limiter ---

interface RateEntry {
  hits: number[];
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  keyFn?: (req: Request) => string;
}) {
  const buckets = new Map<string, RateEntry>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const custom = options.keyFn ? options.keyFn(req) : '';
    const key = `${options.keyPrefix}:${ip}:${custom}`;

    const entry = buckets.get(key) ?? { hits: [] };
    entry.hits = entry.hits.filter((ts) => ts > cutoff);

    if (entry.hits.length >= options.maxRequests) {
      const oldest = entry.hits[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Please wait ${retryAfterSec}s before trying again.`,
      });
      return;
    }

    entry.hits.push(now);
    buckets.set(key, entry);
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.hits.every((ts) => ts <= cutoff)) buckets.delete(k);
      }
    }
    next();
  };
}
