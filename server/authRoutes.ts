import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import {
  clearPkceCookie,
  clearSessionCookies,
  readAndVerifyPkceCookie,
  readAuthCookies,
  requireAuth,
  resolveAuthFromRequest,
  resolveProfileForClaims,
  rotateRefreshSession,
  setPkceCookie,
  setSessionCookies,
  updateUserProfileInSupabase,
  type AuthenticatedRequest,
} from './auth';
import { isRefreshTokenRotatedOrRevoked, revokeTokenAndSession, verifySupabaseJwt } from './jwt';
import {
  createRateLimiter,
  getOrIssueCsrfToken,
  getSafeAppBaseUrl,
  safeEqual,
  sanitizeAppRedirect,
} from './security';
import {
  createEphemeralSupabaseClient,
  createUserScopedSupabaseClient,
  getSupabaseAdmin,
  isSupabaseConfigured,
} from './supabase';
import { deleteAllUserData } from './store';
import { sanitizeVehicleConfig } from '../src/shared/physics';
import { isValidEmailAddress, normalizeEmail } from '../src/shared/validation';

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password must be 128 characters or fewer.';
  if (!/[a-z]/.test(password)) return 'Password must include a lowercase letter.';
  if (!/[A-Z]/.test(password)) return 'Password must include an uppercase letter.';
  if (!/[0-9]/.test(password)) return 'Password must include a number.';
  return null;
}

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  keyPrefix: 'auth-login',
  keyFn: (req) => String(req.body?.email || '').trim().toLowerCase().slice(0, 80),
});

const registerLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 6,
  keyPrefix: 'auth-register',
});

const magicLinkLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'auth-magic',
  keyFn: (req) => String(req.body?.email || '').trim().toLowerCase().slice(0, 80),
});

const resetLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'auth-reset',
  keyFn: (req) => String(req.body?.email || '').trim().toLowerCase().slice(0, 80),
});

const refreshLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'auth-refresh',
});

const deleteAccountLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'auth-delete-account',
});

const exchangeLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'auth-exchange',
});

const logoutLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'auth-logout',
});

const profileLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 40,
  keyPrefix: 'auth-profile',
});

export function createAuthRouter(): Router {
  const router = Router();

  router.get('/csrf', (req: Request, res: Response) => {
    const csrfToken = getOrIssueCsrfToken(req, res);
    res.json({ csrfToken });
  });

  // Restore session safely using HttpOnly cookies; rotates via refresh token if access token expired
  router.get('/me', async (req: Request, res: Response) => {
    const csrfToken = getOrIssueCsrfToken(req, res);
    const configured = isSupabaseConfigured();

    const resolved = await resolveAuthFromRequest(req);
    if (resolved.user) {
      res.json({
        authenticated: true,
        user: resolved.user,
        role: resolved.user.role,
        supabaseConfigured: configured,
        csrfToken,
      });
      return;
    }

    const { refreshToken } = readAuthCookies(req);
    if (refreshToken && configured && !resolved.removedAccount) {
      const rotated = await rotateRefreshSession(req, res, refreshToken);
      if (rotated.ok) {
        res.json({
          authenticated: true,
          user: rotated.user,
          role: rotated.user.role,
          supabaseConfigured: configured,
          csrfToken,
        });
        return;
      }
    }

    if (resolved.failureReason || resolved.removedAccount) {
      clearSessionCookies(req, res);
    }

    res.json({
      authenticated: false,
      user: null,
      role: 'guest',
      supabaseConfigured: configured,
      csrfToken,
    });
  });

  router.post('/register', registerLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({
        error: 'Supabase authentication is not configured on the server yet.',
      });
      return;
    }

    const name = String(req.body?.name ?? '').trim().slice(0, 48);
    const email = normalizeEmail(String(req.body?.email ?? ''));
    const password = String(req.body?.password ?? '');
    const acceptedTerms = Boolean(req.body?.acceptedTerms);

    if (name.length < 2) {
      res.status(400).json({ error: 'Display name must be at least 2 characters.' });
      return;
    }
    if (!isValidEmailAddress(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    const pwError = validatePasswordStrength(password);
    if (pwError) {
      res.status(400).json({ error: pwError });
      return;
    }
    if (!acceptedTerms) {
      res.status(400).json({ error: 'Please accept the Terms and Privacy Policy to continue.' });
      return;
    }

    const client = createEphemeralSupabaseClient();
    if (!client) {
      res.status(503).json({ error: 'Authentication client unavailable.' });
      return;
    }

    const baseUrl = getSafeAppBaseUrl(req);
    const { data, error } = await client.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: `${baseUrl}/api/auth/callback?next=/`,
        data: {
          full_name: name,
          name,
        },
      },
    });

    if (error) {
      const msg = error.message.toLowerCase();
      if (msg.includes('already') || msg.includes('registered') || msg.includes('exists')) {
        res.status(409).json({
          error: 'An account with this email already exists. Try signing in or resetting your password.',
        });
        return;
      }
      res.status(400).json({ error: error.message });
      return;
    }

    // Supabase returns empty identities array when email already exists with obfuscation enabled
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      res.status(409).json({
        error: 'An account with this email already exists. Please sign in instead.',
      });
      return;
    }

    if (data.session?.access_token && data.session?.refresh_token) {
      try {
        const claims = await verifySupabaseJwt(data.session.access_token);
        const user = await resolveProfileForClaims(claims, { allowCreateIfMissing: true });
        setSessionCookies(req, res, {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          accessMaxAgeSec: Math.max(60, claims.exp - Math.floor(Date.now() / 1000)),
          rememberMe: true,
        });
        res.status(201).json({
          authenticated: true,
          requiresEmailVerification: false,
          user,
          csrfToken: getOrIssueCsrfToken(req, res),
        });
        return;
      } catch {
        // Fall through to verification pending if JWT could not be immediately verified
      }
    }

    res.status(201).json({
      authenticated: false,
      requiresEmailVerification: true,
      email,
      message: 'Account created. Check your inbox to verify your email before signing in.',
    });
  });

  router.post('/login', loginLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({
        error: 'Supabase authentication is not configured on the server yet.',
      });
      return;
    }

    const email = normalizeEmail(String(req.body?.email ?? ''));
    const password = String(req.body?.password ?? '');
    const rememberMe = req.body?.rememberMe !== false;

    if (!isValidEmailAddress(email) || !password) {
      res.status(400).json({ error: 'Valid email and password are required.' });
      return;
    }

    const client = createEphemeralSupabaseClient();
    if (!client) {
      res.status(503).json({ error: 'Authentication service unavailable.' });
      return;
    }

    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data.session?.access_token || !data.session?.refresh_token) {
      const msg = (error?.message || '').toLowerCase();
      if (msg.includes('confirm')) {
        res.status(403).json({
          error: 'Please verify your email address before signing in.',
          needsVerification: true,
        });
        return;
      }
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    try {
      const claims = await verifySupabaseJwt(data.session.access_token);
      const user = await resolveProfileForClaims(claims);
      setSessionCookies(req, res, {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        accessMaxAgeSec: Math.max(60, claims.exp - Math.floor(Date.now() / 1000)),
        rememberMe,
      });

      res.json({
        authenticated: true,
        user,
        csrfToken: getOrIssueCsrfToken(req, res),
      });
    } catch (err) {
      await revokeTokenAndSession({
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
      });
      clearSessionCookies(req, res);
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Unable to verify session token.',
      });
    }
  });

  router.post('/magic-link', magicLinkLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({ error: 'Supabase authentication is not configured on the server yet.' });
      return;
    }

    const email = normalizeEmail(String(req.body?.email ?? ''));
    if (!isValidEmailAddress(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const client = createEphemeralSupabaseClient();
    if (!client) {
      res.status(503).json({ error: 'Authentication service unavailable.' });
      return;
    }

    const baseUrl = getSafeAppBaseUrl(req);
    const { error } = await client.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: `${baseUrl}/api/auth/callback?next=/`,
      },
    });

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    res.json({
      ok: true,
      message: 'Magic link and 6-digit login code sent to your email.',
    });
  });

  router.post('/verify-otp', loginLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({ error: 'Supabase authentication is not configured on the server yet.' });
      return;
    }

    const email = normalizeEmail(String(req.body?.email ?? ''));
    const token = String(req.body?.token ?? '').replace(/\s+/g, '');
    const rawType = String(req.body?.type ?? 'email');
    const type: 'signup' | 'email' | 'recovery' =
      rawType === 'signup' ? 'signup' : rawType === 'recovery' ? 'recovery' : 'email';

    if (!isValidEmailAddress(email) || !/^\d{6,10}$/.test(token)) {
      res.status(400).json({ error: 'Valid email and 6-digit verification code are required.' });
      return;
    }

    const client = createEphemeralSupabaseClient();
    if (!client) {
      res.status(503).json({ error: 'Authentication service unavailable.' });
      return;
    }

    const { data, error } = await client.auth.verifyOtp({ email, token, type });
    if (error || !data.session?.access_token || !data.session?.refresh_token) {
      res.status(401).json({ error: error?.message || 'Invalid or expired verification code.' });
      return;
    }

    try {
      const claims = await verifySupabaseJwt(data.session.access_token);
      const user = await resolveProfileForClaims(claims);
      setSessionCookies(req, res, {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        accessMaxAgeSec: Math.max(60, claims.exp - Math.floor(Date.now() / 1000)),
        rememberMe: true,
      });
      res.json({
        authenticated: true,
        type,
        user,
        csrfToken: getOrIssueCsrfToken(req, res),
      });
    } catch (err) {
      clearSessionCookies(req, res);
      res.status(401).json({ error: err instanceof Error ? err.message : 'OTP session invalid.' });
    }
  });

  router.post('/resend-verification', magicLinkLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({ error: 'Supabase authentication is not configured on the server yet.' });
      return;
    }

    const email = normalizeEmail(String(req.body?.email ?? ''));
    if (!isValidEmailAddress(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const client = createEphemeralSupabaseClient();
    if (!client) {
      res.status(503).json({ error: 'Authentication service unavailable.' });
      return;
    }

    const baseUrl = getSafeAppBaseUrl(req);
    const { error } = await client.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: `${baseUrl}/api/auth/callback?next=/` },
    });

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    res.json({ ok: true, message: 'Verification email resent. Check your inbox and spam folder.' });
  });

  // Google OAuth Initiation (Server-Side PKCE State + Code Verifier in HttpOnly Cookie)
  router.get('/oauth/google', async (req: Request, res: Response) => {
    const safeNext = sanitizeAppRedirect(req.query.next);
    if (!isSupabaseConfigured()) {
      res.redirect(`/login?oauth_error=${encodeURIComponent('Supabase authentication is not configured yet.')}`);
      return;
    }

    const state = crypto.randomBytes(16).toString('hex');
    const baseUrl = getSafeAppBaseUrl(req);
    const callbackUrl = `${baseUrl}/api/auth/callback?state=${encodeURIComponent(state)}`;

    // Intercept PKCE code_verifier generated by Supabase client without exposing it to browser JS
    let capturedVerifier = '';
    const pkceStorage: Record<string, string> = {};
    const { createClient } = await import('@supabase/supabase-js');
    const { getSupabasePublicKey, getSupabaseSecretKey, getSupabaseUrl } = await import('./supabase');
    const pkceClient = createClient(getSupabaseUrl(), getSupabasePublicKey() || getSupabaseSecretKey(), {
      auth: {
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        flowType: 'pkce',
        storage: {
          getItem: (k: string) => pkceStorage[k] ?? null,
          setItem: (k: string, v: string) => {
            pkceStorage[k] = v;
            if (k.includes('code-verifier')) capturedVerifier = v;
          },
          removeItem: (k: string) => {
            delete pkceStorage[k];
          },
        },
      },
    });

    const { data, error } = await pkceClient.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: callbackUrl,
        skipBrowserRedirect: true,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      },
    });

    if (error || !data?.url) {
      res.redirect(
        `/login?oauth_error=${encodeURIComponent(error?.message || 'Unable to initiate Google sign-in.')}`,
      );
      return;
    }

    const verifierKey = Object.keys(pkceStorage).find((k) => k.includes('code-verifier'));
    const verifier = capturedVerifier || (verifierKey ? pkceStorage[verifierKey] : '');
    if (!verifier) {
      res.redirect('/login?oauth_error=' + encodeURIComponent('OAuth PKCE verifier setup failed.'));
      return;
    }

    setPkceCookie(req, res, { state, verifier, next: safeNext });
    res.redirect(data.url);
  });

  // OAuth / Magic-Link / Email-Verification / Password-Recovery Callback Handler
  router.get('/callback', async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const tokenHash = typeof req.query.token_hash === 'string' ? req.query.token_hash : '';
    const otpType = typeof req.query.type === 'string' ? req.query.type : '';
    const queryState = typeof req.query.state === 'string' ? req.query.state : '';
    const nextPath = sanitizeAppRedirect(req.query.next);
    const isRecoveryFlow = otpType === 'recovery' || nextPath.startsWith('/reset-password');
    const errorRoute = isRecoveryFlow ? '/forgot-password' : '/login';

    const oauthError = req.query.error_description || req.query.error;
    if (oauthError) {
      clearPkceCookie(req, res);
      res.redirect(`${errorRoute}?oauth_error=${encodeURIComponent(String(oauthError).slice(0, 180))}`);
      return;
    }

    if (!isSupabaseConfigured()) {
      res.redirect(`${errorRoute}?oauth_error=${encodeURIComponent('Supabase is not configured.')}`);
      return;
    }

    // 1. OAuth PKCE Exchange
    if (code) {
      const pkce = readAndVerifyPkceCookie(req);
      clearPkceCookie(req, res);

      if (!pkce || !queryState || !safeEqual(pkce.state, queryState)) {
        const msg = !pkce && !queryState
          ? 'This email link has expired or used an incompatible session. Request a fresh link or enter your 6-digit code.'
          : 'OAuth state validation failed or expired. Please try again.';
        res.redirect(`${errorRoute}?oauth_error=${encodeURIComponent(msg)}`);
        return;
      }

      const { createClient } = await import('@supabase/supabase-js');
      const { getSupabasePublicKey, getSupabaseSecretKey, getSupabaseUrl } = await import('./supabase');
      const supabaseUrl = getSupabaseUrl();
      const refMatch = supabaseUrl.match(/^https:\/\/([a-z0-9-]+)\.supabase/i);
      const storageKey = refMatch ? `sb-${refMatch[1]}-auth-token-code-verifier` : 'supabase.auth.token-code-verifier';
      const pkceStorage: Record<string, string> = {
        [storageKey]: pkce.verifier,
      };

      const exchangeClient = createClient(supabaseUrl, getSupabasePublicKey() || getSupabaseSecretKey(), {
        auth: {
          persistSession: true,
          autoRefreshToken: false,
          detectSessionInUrl: false,
          flowType: 'pkce',
          storage: {
            getItem: (k: string) => (k.includes('code-verifier') ? pkce.verifier : pkceStorage[k] ?? null),
            setItem: (k: string, v: string) => {
              pkceStorage[k] = v;
            },
            removeItem: (k: string) => {
              delete pkceStorage[k];
            },
          },
        },
      });

      const { data, error } = await exchangeClient.auth.exchangeCodeForSession(code);
      if (error || !data.session?.access_token || !data.session?.refresh_token) {
        res.redirect(
          `${errorRoute}?oauth_error=${encodeURIComponent(error?.message || 'Could not complete authentication.')}`,
        );
        return;
      }

      try {
        const claims = await verifySupabaseJwt(data.session.access_token);
        await resolveProfileForClaims(claims);
        setSessionCookies(req, res, {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          accessMaxAgeSec: Math.max(60, claims.exp - Math.floor(Date.now() / 1000)),
          rememberMe: true,
        });
        res.redirect(sanitizeAppRedirect(pkce.next));
        return;
      } catch {
        clearSessionCookies(req, res);
        res.redirect(`${errorRoute}?oauth_error=${encodeURIComponent('Received invalid authentication token.')}`);
        return;
      }
    }

    // 2. Email Link Verification / Magic Link / Password Recovery (token_hash)
    if (tokenHash && otpType) {
      const client = createEphemeralSupabaseClient();
      if (!client) {
        res.redirect(`${errorRoute}?oauth_error=Service%20unavailable`);
        return;
      }
      const allowedTypes = ['signup', 'magiclink', 'recovery', 'email_change', 'email'] as const;
      const safeType = (allowedTypes as readonly string[]).includes(otpType)
        ? (otpType as (typeof allowedTypes)[number])
        : 'email';

      const { data, error } = await client.auth.verifyOtp({
        token_hash: tokenHash,
        type: safeType,
      });

      if (error || !data.session?.access_token || !data.session?.refresh_token) {
        const target = safeType === 'recovery' ? '/forgot-password' : '/login';
        res.redirect(`${target}?oauth_error=${encodeURIComponent(error?.message || 'Verification link expired.')}`);
        return;
      }

      try {
        const claims = await verifySupabaseJwt(data.session.access_token);
        await resolveProfileForClaims(claims);
        setSessionCookies(req, res, {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          accessMaxAgeSec: Math.max(60, claims.exp - Math.floor(Date.now() / 1000)),
          rememberMe: true,
        });
        res.redirect(safeType === 'recovery' ? '/reset-password?recovery=1' : nextPath);
        return;
      } catch {
        clearSessionCookies(req, res);
        const target = safeType === 'recovery' ? '/forgot-password' : '/login';
        res.redirect(`${target}?oauth_error=Token%20verification%20failed`);
        return;
      }
    }

    // 3. Implicit fragment fallback (browser preserves #access_token=... or #error_description=... across redirect)
    res.redirect(isRecoveryFlow ? '/reset-password' : nextPath);
  });

  // Exchanges tokens captured once from URL fragment (legacy Supabase email templates) into HttpOnly cookies
  router.post('/exchange', exchangeLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({ error: 'Supabase authentication is not configured.' });
      return;
    }
    const accessToken = String(req.body?.accessToken ?? '');
    const refreshToken = String(req.body?.refreshToken ?? '');
    if (!accessToken || !refreshToken) {
      res.status(400).json({ error: 'Missing session exchange credentials.' });
      return;
    }
    if (isRefreshTokenRotatedOrRevoked(refreshToken)) {
      clearSessionCookies(req, res);
      res.status(401).json({ error: 'Session refresh token has been revoked or already used.' });
      return;
    }

    try {
      const claims = await verifySupabaseJwt(accessToken);
      const user = await resolveProfileForClaims(claims);
      setSessionCookies(req, res, {
        accessToken,
        refreshToken,
        accessMaxAgeSec: Math.max(60, claims.exp - Math.floor(Date.now() / 1000)),
        rememberMe: true,
      });
      res.json({
        authenticated: true,
        user,
        csrfToken: getOrIssueCsrfToken(req, res),
      });
    } catch (err) {
      clearSessionCookies(req, res);
      res.status(401).json({ error: err instanceof Error ? err.message : 'Invalid session exchange token.' });
    }
  });

  router.post('/refresh', refreshLimiter, async (req: Request, res: Response) => {
    const { refreshToken } = readAuthCookies(req);
    if (!refreshToken) {
      clearSessionCookies(req, res);
      res.status(401).json({ error: 'No refresh session present.' });
      return;
    }

    const result = await rotateRefreshSession(req, res, refreshToken);
    if (!result.ok) {
      res.status(401).json({ error: result.error });
      return;
    }

    res.json({
      authenticated: true,
      user: result.user,
      csrfToken: getOrIssueCsrfToken(req, res),
    });
  });

  router.post('/forgot-password', resetLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({ error: 'Supabase authentication is not configured on the server yet.' });
      return;
    }

    const email = normalizeEmail(String(req.body?.email ?? ''));
    if (!isValidEmailAddress(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const client = createEphemeralSupabaseClient();
    if (!client) {
      res.status(503).json({ error: 'Authentication service unavailable.' });
      return;
    }

    const baseUrl = getSafeAppBaseUrl(req);
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: `${baseUrl}/api/auth/callback?type=recovery&next=/reset-password`,
    });

    if (
      error &&
      (error.status === 429 || /rate limit|after \d+ second|too many/i.test(error.message))
    ) {
      res.status(429).json({ error: error.message });
      return;
    }

    // Return non-enumerating success response for all other outcomes
    res.json({
      ok: true,
      email,
      message: 'If an account matches that email, we sent both a 6-digit reset code and a recovery link.',
    });
  });

  // Verify 6-digit recovery OTP and update password atomically in one step
  router.post('/reset-password-otp', resetLimiter, async (req: Request, res: Response) => {
    if (!isSupabaseConfigured()) {
      res.status(503).json({ error: 'Supabase authentication is not configured on the server yet.' });
      return;
    }

    const email = normalizeEmail(String(req.body?.email ?? ''));
    const token = String(req.body?.token ?? '').replace(/\s+/g, '');
    const newPassword = String(req.body?.password ?? '');

    if (!isValidEmailAddress(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (!/^\d{6,10}$/.test(token)) {
      res.status(400).json({ error: 'Please enter the 6-digit reset code from your email.' });
      return;
    }
    const pwError = validatePasswordStrength(newPassword);
    if (pwError) {
      res.status(400).json({ error: pwError });
      return;
    }

    const client = createEphemeralSupabaseClient();
    if (!client) {
      res.status(503).json({ error: 'Authentication service unavailable.' });
      return;
    }

    const { data, error } = await client.auth.verifyOtp({
      email,
      token,
      type: 'recovery',
    });

    if (error || !data.session?.access_token || !data.session?.refresh_token) {
      res.status(401).json({
        error: error?.message || 'Invalid or expired reset code. Please request a new code.',
      });
      return;
    }

    try {
      const claims = await verifySupabaseJwt(data.session.access_token);
      const userClient = createUserScopedSupabaseClient(data.session.access_token);
      if (!userClient) {
        res.status(503).json({ error: 'Unable to open recovery session for password update.' });
        return;
      }

      const { error: updateError } = await userClient.auth.updateUser({ password: newPassword });
      if (updateError) {
        res.status(400).json({ error: updateError.message || 'Could not update password.' });
        return;
      }

      const user = await resolveProfileForClaims(claims);
      setSessionCookies(req, res, {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        accessMaxAgeSec: Math.max(60, claims.exp - Math.floor(Date.now() / 1000)),
        rememberMe: true,
      });

      res.json({
        ok: true,
        authenticated: true,
        user,
        csrfToken: getOrIssueCsrfToken(req, res),
        message: 'Password updated! You are now signed in.',
      });
    } catch (err) {
      clearSessionCookies(req, res);
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Recovery session could not be verified.',
      });
    }
  });

  router.post('/reset-password', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    if (!isSupabaseConfigured() || !req.accessToken) {
      res.status(503).json({ error: 'Supabase authentication is not configured.' });
      return;
    }

    const newPassword = String(req.body?.password ?? '');
    const pwError = validatePasswordStrength(newPassword);
    if (pwError) {
      res.status(400).json({ error: pwError });
      return;
    }

    const userClient = createUserScopedSupabaseClient(req.accessToken);
    if (!userClient) {
      res.status(401).json({ error: 'Invalid session for password update.' });
      return;
    }

    const { error } = await userClient.auth.updateUser({ password: newPassword });
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    res.json({ ok: true, message: 'Password updated successfully.' });
  });

  router.post('/logout', logoutLimiter, async (req: Request, res: Response) => {
    const { accessToken, refreshToken } = readAuthCookies(req);
    let userId: string | null = null;
    let sessionId: string | null = null;
    let expMs: number | undefined;

    if (accessToken) {
      try {
        const claims = await verifySupabaseJwt(accessToken);
        userId = claims.userId;
        sessionId = claims.sessionId;
        expMs = claims.exp * 1000;
      } catch {
        // Already expired or invalid; still revoke token hash and clear cookies
      }

      const admin = getSupabaseAdmin();
      if (admin) {
        try {
          await admin.auth.admin.signOut(accessToken, 'global');
        } catch {
          // Continue clearing local revocation + cookies cleanly
        }
      }
    }

    await revokeTokenAndSession({
      accessToken,
      refreshToken,
      sessionId,
      userId,
      expiresAtMs: expMs,
    });

    clearSessionCookies(req, res);
    res.json({ ok: true, csrfToken: getOrIssueCsrfToken(req, res) });
  });

  router.get('/profile', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.json({ user: req.authUser });
  });

  router.put('/profile', profileLimiter, requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const rawName = req.body?.name;
    let cleanName: string | undefined;
    if (rawName !== undefined) {
      cleanName = String(rawName).trim().slice(0, 24);
      if (cleanName.length < 2) {
        res.status(400).json({ error: 'Driver name must be at least 2 characters.' });
        return;
      }
    }

    const cleanCar = sanitizeVehicleConfig(req.body?.carConfig);
    if (cleanName === undefined && cleanCar === undefined) {
      res.status(400).json({ error: 'Provide a driver name or car configuration to update.' });
      return;
    }

    if (getSupabaseAdmin()) {
      const saved = await updateUserProfileInSupabase(req.authUser!.id, {
        ...(cleanName !== undefined ? { displayName: cleanName } : {}),
        ...(cleanCar !== undefined ? { carConfig: cleanCar } : {}),
      });
      if (!saved.ok) {
        res.status(500).json({ error: saved.error });
        return;
      }
    }

    const updatedUser = {
      ...req.authUser!,
      ...(cleanName !== undefined ? { name: cleanName } : {}),
      ...(cleanCar !== undefined ? { carConfig: cleanCar } : {}),
    };
    res.json({ user: updatedUser });
  });

  // Permanently delete the signed-in user's account, profile, drafts, and published tracks
  router.delete(
    '/account',
    deleteAccountLimiter,
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const userId = req.authUser!.id;
      const email = req.authUser!.email;
      const confirmation = String(req.body?.confirmation ?? '').trim();
      const password = String(req.body?.password ?? '');

      if (confirmation !== 'DELETE') {
        res.status(400).json({ error: 'Please type DELETE in uppercase to confirm account deletion.' });
        return;
      }

      const admin = getSupabaseAdmin();
      let requiresPasswordCheck = req.authUser!.provider === 'email';
      if (admin) {
        try {
          const { data: userRes } = await admin.auth.admin.getUserById(userId);
          const identities = userRes?.user?.identities;
          if (Array.isArray(identities) && identities.length > 0) {
            requiresPasswordCheck = identities.some((id) => id.provider === 'email');
          }
        } catch {
          // Fall back to JWT provider claim
        }
      }

      if (requiresPasswordCheck && isSupabaseConfigured()) {
        if (!password) {
          res.status(400).json({ error: 'Please enter your current password to confirm account deletion.' });
          return;
        }
        const client = createEphemeralSupabaseClient();
        if (!client) {
          res.status(503).json({ error: 'Authentication service unavailable.' });
          return;
        }
        const { error: pwErr } = await client.auth.signInWithPassword({ email, password });
        if (pwErr) {
          res.status(401).json({ error: 'Incorrect password. Account deletion cancelled.' });
          return;
        }
      }

      const { deletedTrackCount } = await deleteAllUserData(userId);
      const { refreshToken } = readAuthCookies(req);

      if (admin) {
        try {
          await admin.from('revoked_sessions').delete().eq('user_id', userId);
        } catch {
          // Non-fatal
        }

        try {
          await admin.from('profiles').delete().eq('id', userId);
        } catch {
          // Non-fatal if profiles row already absent
        }

        try {
          const { error: deleteAuthErr } = await admin.auth.admin.deleteUser(userId);
          if (deleteAuthErr && !/not found/i.test(deleteAuthErr.message || '')) {
            res.status(500).json({ error: 'Could not delete authentication credentials. Please try again.' });
            return;
          }
        } catch (err) {
          res.status(500).json({
            error: err instanceof Error ? err.message : 'Failed to remove authentication account.',
          });
          return;
        }
      }

      await revokeTokenAndSession({
        accessToken: req.accessToken,
        refreshToken,
        sessionId: null,
        userId,
        expiresAtMs: Date.now() + 24 * 60 * 60 * 1000,
      });

      clearSessionCookies(req, res);
      res.json({
        ok: true,
        deleted: true,
        deletedTrackCount,
        csrfToken: getOrIssueCsrfToken(req, res),
      });
    },
  );

  return router;
}
