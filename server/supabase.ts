import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export function getSupabaseUrl(): string {
  return (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
}

export function getSupabaseSecretKey(): string {
  return (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
}

export function getSupabasePublicKey(): string {
  return (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
}

export function getSupabaseSecretKeyKind():
  | 'missing'
  | 'sb_secret'
  | 'sb_publishable'
  | 'jwt_service_role'
  | 'jwt_anon'
  | 'unknown' {
  const key = getSupabaseSecretKey();
  if (!key) return 'missing';
  if (key.startsWith('sb_secret_')) return 'sb_secret';
  if (key.startsWith('sb_publishable_')) return 'sb_publishable';
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
        role?: string;
      };
      if (payload.role === 'service_role') return 'jwt_service_role';
      if (payload.role === 'anon') return 'jwt_anon';
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseUrl() && (getSupabaseSecretKey() || getSupabasePublicKey()));
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminKeySig = '';
let testAdminOverride: SupabaseClient | null | undefined = undefined;

export function setSupabaseAdminForTests(client: SupabaseClient | null | undefined): void {
  testAdminOverride = client;
}

export function getSupabaseAdmin(): SupabaseClient | null {
  if (testAdminOverride !== undefined) {
    return testAdminOverride;
  }
  const url = getSupabaseUrl();
  const key = getSupabaseSecretKey();
  if (!url || !key) return null;

  const sig = `${url}:${key.slice(0, 12)}`;
  if (cachedAdminClient && cachedAdminKeySig === sig) {
    return cachedAdminClient;
  }

  cachedAdminClient = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  cachedAdminKeySig = sig;
  return cachedAdminClient;
}

let testEphemeralFactory: ((options?: { flowType?: 'pkce' | 'implicit' }) => SupabaseClient | null) | undefined = undefined;
let testUserScopedFactory: ((accessToken: string) => SupabaseClient | null) | undefined = undefined;

export function setAuthClientFactoriesForTests(factories?: {
  ephemeral?: ((options?: { flowType?: 'pkce' | 'implicit' }) => SupabaseClient | null) | undefined;
  userScoped?: ((accessToken: string) => SupabaseClient | null) | undefined;
}): void {
  testEphemeralFactory = factories?.ephemeral;
  testUserScopedFactory = factories?.userScoped;
}

export function createEphemeralSupabaseClient(options?: { flowType?: 'pkce' | 'implicit' }): SupabaseClient | null {
  if (testEphemeralFactory !== undefined) {
    return testEphemeralFactory(options);
  }
  const url = getSupabaseUrl();
  const key = getSupabasePublicKey() || getSupabaseSecretKey();
  if (!url || !key) return null;

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      // Stateless server email flows (signup, recovery, magic link) cannot store a browser PKCE code_verifier;
      // Google OAuth explicitly opts into 'pkce' with an HttpOnly signed cookie.
      flowType: options?.flowType ?? 'implicit',
    },
  });
}

export function createUserScopedSupabaseClient(accessToken: string): SupabaseClient | null {
  if (testUserScopedFactory !== undefined) {
    return testUserScopedFactory(accessToken);
  }
  const url = getSupabaseUrl();
  const key = getSupabasePublicKey() || getSupabaseSecretKey();
  if (!url || !key || !accessToken) return null;

  return createClient(url, key, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
