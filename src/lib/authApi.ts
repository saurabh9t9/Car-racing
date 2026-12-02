// CSRF token kept strictly in JS memory (never in localStorage or sessionStorage)
let inMemoryCsrfToken: string | null = null;

export function setInMemoryCsrfToken(token: string | null | undefined): void {
  if (typeof token === 'string' && token.includes('.')) {
    inMemoryCsrfToken = token;
  } else if (token === null) {
    inMemoryCsrfToken = null;
  }
}

export function getInMemoryCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export async function ensureCsrfToken(): Promise<string> {
  if (inMemoryCsrfToken) return inMemoryCsrfToken;
  const res = await fetch('/api/auth/csrf', {
    method: 'GET',
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => ({}))) as { csrfToken?: string };
  if (data.csrfToken) {
    inMemoryCsrfToken = data.csrfToken;
    return data.csrfToken;
  }
  return '';
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method || 'GET').toUpperCase();
  const headers = new Headers(init?.headers || {});

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const token = await ensureCsrfToken();
    if (token) {
      headers.set('X-CSRF-Token', token);
    }
  }

  const res = await fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  // If CSRF token was stale (e.g. server restarted), refresh CSRF once and retry mutation
  if (
    res.status === 403 &&
    method !== 'GET' &&
    method !== 'HEAD' &&
    method !== 'OPTIONS'
  ) {
    const cloned = res.clone();
    const body = (await cloned.json().catch(() => ({}))) as { error?: string };
    if (body.error && body.error.toLowerCase().includes('csrf')) {
      inMemoryCsrfToken = null;
      const freshToken = await ensureCsrfToken();
      if (freshToken) {
        headers.set('X-CSRF-Token', freshToken);
        return fetch(input, {
          ...init,
          headers,
          credentials: 'same-origin',
        });
      }
    }
  }

  return res;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Too weak' | 'Weak' | 'Fair' | 'Strong' | 'Very strong';
  checks: {
    minLength: boolean;
    hasLower: boolean;
    hasUpper: boolean;
    hasNumber: boolean;
    hasSymbol: boolean;
  };
  valid: boolean;
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const checks = {
    minLength: password.length >= 8,
    hasLower: /[a-z]/.test(password),
    hasUpper: /[A-Z]/.test(password),
    hasNumber: /[0-9]/.test(password),
    hasSymbol: /[^a-zA-Z0-9]/.test(password),
  };

  let raw = 0;
  if (checks.minLength) raw++;
  if (checks.hasLower && checks.hasUpper) raw++;
  if (checks.hasNumber) raw++;
  if (checks.hasSymbol || password.length >= 12) raw++;

  const score = Math.min(4, Math.max(0, raw)) as 0 | 1 | 2 | 3 | 4;
  const labels: Record<0 | 1 | 2 | 3 | 4, PasswordStrengthResult['label']> = {
    0: 'Too weak',
    1: 'Weak',
    2: 'Fair',
    3: 'Strong',
    4: 'Very strong',
  };

  return {
    score,
    label: labels[score],
    checks,
    valid: checks.minLength && checks.hasLower && checks.hasUpper && checks.hasNumber,
  };
}

export { isValidEmailAddress, normalizeEmail } from '../shared/validation';


