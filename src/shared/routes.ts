export type KnownAuthRoute = 'login' | 'register' | 'forgot-password' | 'reset-password';

export function normalizeAppPathname(pathname: string): string {
  const withoutHashOrQuery = pathname.split(/[?#]/, 1)[0] ?? '/';
  const collapsed = withoutHashOrQuery.replace(/\/+$/, '');
  return collapsed || '/';
}

export function parseKnownAuthRoute(pathname: string): KnownAuthRoute | null {
  const clean = normalizeAppPathname(pathname);
  if (clean === '/login') return 'login';
  if (clean === '/register') return 'register';
  if (clean === '/forgot-password') return 'forgot-password';
  if (clean === '/reset-password') return 'reset-password';
  return null;
}

export function isKnownAppPath(pathname: string): boolean {
  const clean = normalizeAppPathname(pathname);
  return clean === '/' || parseKnownAuthRoute(clean) !== null;
}

export function isNotFoundAppPath(pathname: string): boolean {
  const clean = normalizeAppPathname(pathname);
  return clean === '/404' || !isKnownAppPath(clean);
}
