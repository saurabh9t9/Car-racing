import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, setInMemoryCsrfToken } from '../lib/authApi';
import type { AuthSessionResponse, AuthUser, UserRole, VehicleConfig } from '../shared/types';
import { STUDIO_AUTOSAVE_KEY, STUDIO_PROJECTS_STORAGE_KEY } from '../trackBuilder/utils/localDrafts';

export type AuthRouteView = 'login' | 'register' | 'forgot-password' | 'reset-password' | null;

interface RegisterPayload {
  name: string;
  email: string;
  password: string;
  acceptedTerms: boolean;
}

interface RegisterResult {
  ok: boolean;
  requiresEmailVerification?: boolean;
  email?: string;
  error?: string;
}

interface ActionResult {
  ok: boolean;
  message?: string;
  error?: string;
  needsVerification?: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  role: UserRole;
  loading: boolean;
  isAuthenticated: boolean;
  isGuest: boolean;
  supabaseConfigured: boolean;
  authError: string | null;
  activeAuthView: AuthRouteView;
  openAuthView: (view: AuthRouteView, reason?: string, options?: { preserveError?: boolean }) => void;
  closeAuthView: () => void;
  clearError: () => void;
  restoreSession: () => Promise<void>;
  login: (email: string, password: string, rememberMe: boolean) => Promise<ActionResult>;
  register: (payload: RegisterPayload) => Promise<RegisterResult>;
  verifyOtp: (email: string, token: string, type?: 'email' | 'signup' | 'recovery') => Promise<ActionResult>;
  resendVerification: (email: string) => Promise<ActionResult>;
  forgotPassword: (email: string) => Promise<ActionResult>;
  resetPasswordWithOtp: (email: string, token: string, newPassword: string) => Promise<ActionResult>;
  resetPassword: (newPassword: string) => Promise<ActionResult>;
  updateProfile: (patch: { name?: string; carConfig?: VehicleConfig }) => Promise<ActionResult>;
  loginWithGoogle: (nextPath?: string) => void;
  logout: () => Promise<ActionResult>;
  deleteAccount: (payload: { confirmation: string; password?: string }) => Promise<ActionResult & { deletedTrackCount?: number }>;
  handleSessionExpired: (message?: string) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function parsePathToAuthView(pathname: string): AuthRouteView {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/login') return 'login';
  if (clean === '/register') return 'register';
  if (clean === '/forgot-password') return 'forgot-password';
  if (clean === '/reset-password') return 'reset-password';
  return null;
}

function readUrlAuthError(): string | null {
  const queryErr = new URLSearchParams(window.location.search).get('oauth_error');
  if (queryErr) return queryErr;
  if (window.location.hash && window.location.hash.length > 1) {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const hashErr = hashParams.get('error_description') || hashParams.get('error');
    if (hashErr) return hashErr;
  }
  return null;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [role, setRole] = useState<UserRole>('guest');
  const [loading, setLoading] = useState<boolean>(true);
  const [supabaseConfigured, setSupabaseConfigured] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(() => readUrlAuthError());
  const [activeAuthView, setActiveAuthView] = useState<AuthRouteView>(() => {
    const pathView = parsePathToAuthView(window.location.pathname);
    const initialErr = readUrlAuthError();
    if (initialErr) {
      if (pathView === 'reset-password' || pathView === 'forgot-password') return 'forgot-password';
      return pathView ?? 'login';
    }
    return pathView;
  });

  const applyAuthenticatedUser = useCallback((nextUser: AuthUser | null, csrfToken?: string) => {
    if (csrfToken) setInMemoryCsrfToken(csrfToken);
    if (nextUser) {
      setUser(nextUser);
      setRole(nextUser.role);
    } else {
      setUser(null);
      setRole('guest');
    }
  }, []);

  const restoreSession = useCallback(async () => {
    setLoading(true);
    try {
      // Handle implicit fragment callback or fragment error returned by Supabase email links
      if (window.location.hash && window.location.hash.length > 1) {
        const hashParams = new URLSearchParams(window.location.hash.slice(1));
        const accessToken = hashParams.get('access_token');
        const refreshToken = hashParams.get('refresh_token');
        const hashType = hashParams.get('type');
        const hashErr = hashParams.get('error_description') || hashParams.get('error');

        if (accessToken && refreshToken) {
          // Immediately scrub sensitive fragment values from browser history
          window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
          const exRes = await apiFetch('/api/auth/exchange', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessToken, refreshToken }),
          });
          const exData = (await exRes.json().catch(() => ({}))) as {
            authenticated?: boolean;
            user?: AuthUser;
            csrfToken?: string;
            error?: string;
          };
          if (exRes.ok && exData.authenticated && exData.user) {
            applyAuthenticatedUser(exData.user, exData.csrfToken);
            if (hashType === 'recovery') {
              setActiveAuthView('reset-password');
            } else {
              setActiveAuthView(null);
            }
            setLoading(false);
            return;
          }
          if (exData.error) setAuthError(exData.error);
        } else if (hashErr) {
          window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
          setAuthError(hashErr);
          const pathView = parsePathToAuthView(window.location.pathname);
          if (pathView === 'reset-password' || pathView === 'forgot-password' || hashType === 'recovery') {
            setActiveAuthView('forgot-password');
          } else if (!pathView) {
            setActiveAuthView('login');
          }
        }
      }

      const res = await fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => ({}))) as Partial<AuthSessionResponse>;
      if (data.csrfToken) setInMemoryCsrfToken(data.csrfToken);
      setSupabaseConfigured(Boolean(data.supabaseConfigured));

      if (res.ok && data.authenticated && data.user) {
        applyAuthenticatedUser(data.user, data.csrfToken);
      } else {
        applyAuthenticatedUser(null, data.csrfToken);
      }
    } catch {
      applyAuthenticatedUser(null);
    } finally {
      setLoading(false);
    }
  }, [applyAuthenticatedUser]);

  useEffect(() => {
    void restoreSession();
  }, [restoreSession]);

  // Scrub oauth_error query parameter from URL bar once read into React state
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('oauth_error')) {
      const err = params.get('oauth_error');
      if (err) {
        setAuthError(err);
        setActiveAuthView((prev) => {
          if (prev === 'reset-password') return 'forgot-password';
          return prev ?? 'login';
        });
      }
      params.delete('oauth_error');
      const nextSearch = params.toString();
      const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '');
      window.history.replaceState({}, document.title, nextUrl);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setActiveAuthView(parsePathToAuthView(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openAuthView = useCallback(
    (view: AuthRouteView, reason?: string, options?: { preserveError?: boolean }) => {
      if (reason !== undefined) {
        setAuthError(reason);
      } else if (!options?.preserveError) {
        setAuthError(null);
      }
      setActiveAuthView(view);
      if (view) {
        const targetPath = `/${view}`;
        if (window.location.pathname !== targetPath) {
          window.history.pushState({}, '', targetPath);
        }
      }
    },
    [],
  );

  const closeAuthView = useCallback(() => {
    setAuthError(null);
    setActiveAuthView(null);
    if (parsePathToAuthView(window.location.pathname) !== null) {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const clearError = useCallback(() => setAuthError(null), []);

  const login = useCallback(
    async (email: string, password: string, rememberMe: boolean): Promise<ActionResult> => {
      setAuthError(null);
      try {
        const res = await apiFetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, rememberMe }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          authenticated?: boolean;
          user?: AuthUser;
          csrfToken?: string;
          error?: string;
          needsVerification?: boolean;
        };
        if (!res.ok || !data.authenticated || !data.user) {
          const msg = data.error || 'Sign-in failed.';
          setAuthError(msg);
          return { ok: false, error: msg, needsVerification: data.needsVerification };
        }
        applyAuthenticatedUser(data.user, data.csrfToken);
        closeAuthView();
        return { ok: true };
      } catch {
        const msg = 'Network error while signing in.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
    },
    [applyAuthenticatedUser, closeAuthView],
  );

  const register = useCallback(
    async (payload: RegisterPayload): Promise<RegisterResult> => {
      setAuthError(null);
      try {
        const res = await apiFetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => ({}))) as {
          authenticated?: boolean;
          requiresEmailVerification?: boolean;
          user?: AuthUser;
          email?: string;
          csrfToken?: string;
          error?: string;
        };
        if (!res.ok) {
          const msg = data.error || 'Could not create account.';
          setAuthError(msg);
          return { ok: false, error: msg };
        }
        if (data.authenticated && data.user) {
          applyAuthenticatedUser(data.user, data.csrfToken);
          closeAuthView();
          return { ok: true, requiresEmailVerification: false };
        }
        return {
          ok: true,
          requiresEmailVerification: true,
          email: data.email || payload.email,
        };
      } catch {
        const msg = 'Network error while creating account.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
    },
    [applyAuthenticatedUser, closeAuthView],
  );

  const updateProfile = useCallback(
    async (patch: { name?: string; carConfig?: VehicleConfig }): Promise<ActionResult> => {
      try {
        const res = await apiFetch('/api/auth/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const data = (await res.json().catch(() => ({}))) as { user?: AuthUser; error?: string };
        if (!res.ok || !data.user) {
          return { ok: false, error: data.error || 'Could not update profile.' };
        }
        setUser(data.user);
        setRole(data.user.role);
        return { ok: true, message: 'Driver profile saved.' };
      } catch {
        return { ok: false, error: 'Network error updating profile.' };
      }
    },
    [],
  );

  const verifyOtp = useCallback(
    async (
      email: string,
      token: string,
      type: 'email' | 'signup' | 'recovery' = 'email',
    ): Promise<ActionResult> => {
      setAuthError(null);
      try {
        const res = await apiFetch('/api/auth/verify-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, token, type }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          authenticated?: boolean;
          user?: AuthUser;
          csrfToken?: string;
          error?: string;
        };
        if (!res.ok || !data.authenticated || !data.user) {
          const msg = data.error || 'Invalid verification code.';
          setAuthError(msg);
          return { ok: false, error: msg };
        }
        applyAuthenticatedUser(data.user, data.csrfToken);
        closeAuthView();
        return { ok: true };
      } catch {
        const msg = 'Network error verifying code.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
    },
    [applyAuthenticatedUser, closeAuthView],
  );

  const resendVerification = useCallback(async (email: string): Promise<ActionResult> => {
    setAuthError(null);
    try {
      const res = await apiFetch('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) {
        const msg = data.error || 'Could not resend verification email.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
      return { ok: true, message: data.message };
    } catch {
      const msg = 'Network error resending verification email.';
      setAuthError(msg);
      return { ok: false, error: msg };
    }
  }, []);

  const forgotPassword = useCallback(async (email: string): Promise<ActionResult> => {
    setAuthError(null);
    try {
      const res = await apiFetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) {
        const msg = data.error || 'Could not request password reset.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
      return { ok: true, message: data.message };
    } catch {
      const msg = 'Network error requesting password reset.';
      setAuthError(msg);
      return { ok: false, error: msg };
    }
  }, []);

  const resetPasswordWithOtp = useCallback(
    async (email: string, token: string, newPassword: string): Promise<ActionResult> => {
      setAuthError(null);
      try {
        const res = await apiFetch('/api/auth/reset-password-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, token, password: newPassword }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          authenticated?: boolean;
          user?: AuthUser;
          csrfToken?: string;
          message?: string;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          const msg = data.error || 'Could not verify reset code or update password.';
          setAuthError(msg);
          return { ok: false, error: msg };
        }
        if (data.authenticated && data.user) {
          applyAuthenticatedUser(data.user, data.csrfToken);
        }
        return { ok: true, message: data.message || 'Password updated! You are now signed in.' };
      } catch {
        const msg = 'Network error verifying reset code.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
    },
    [applyAuthenticatedUser],
  );

  const resetPassword = useCallback(async (newPassword: string): Promise<ActionResult> => {
    setAuthError(null);
    try {
      const res = await apiFetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: newPassword }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) {
        const msg = data.error || 'Could not update password.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
      return { ok: true, message: data.message };
    } catch {
      const msg = 'Network error updating password.';
      setAuthError(msg);
      return { ok: false, error: msg };
    }
  }, []);

  const loginWithGoogle = useCallback((nextPath = '/') => {
    setAuthError(null);
    window.location.assign(`/api/auth/oauth/google?next=${encodeURIComponent(nextPath)}`);
  }, []);

  const logout = useCallback(async (): Promise<ActionResult> => {
    setAuthError(null);
    try {
      const res = await apiFetch('/api/auth/logout', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as { csrfToken?: string; error?: string };
      if (!res.ok) {
        const msg = data.error || 'Sign-out failed. Please retry.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
      applyAuthenticatedUser(null, data.csrfToken);
      closeAuthView();
      return { ok: true };
    } catch {
      const msg = 'Network error during sign-out.';
      setAuthError(msg);
      return { ok: false, error: msg };
    }
  }, [applyAuthenticatedUser, closeAuthView]);

  const deleteAccount = useCallback(
    async (payload: { confirmation: string; password?: string }): Promise<ActionResult & { deletedTrackCount?: number }> => {
      setAuthError(null);
      try {
        const res = await apiFetch('/api/auth/account', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          deleted?: boolean;
          deletedTrackCount?: number;
          csrfToken?: string;
          error?: string;
        };
        if (!res.ok || !data.deleted) {
          const msg = data.error || 'Could not delete your account. Please try again.';
          return { ok: false, error: msg };
        }
        try {
          localStorage.removeItem(STUDIO_PROJECTS_STORAGE_KEY);
          localStorage.removeItem(STUDIO_AUTOSAVE_KEY);
        } catch {
          // Ignore storage unavailability
        }
        applyAuthenticatedUser(null, data.csrfToken);
        closeAuthView();
        window.dispatchEvent(new CustomEvent('turbo-drifter:account-deleted'));
        return {
          ok: true,
          deletedTrackCount: typeof data.deletedTrackCount === 'number' ? data.deletedTrackCount : 0,
        };
      } catch {
        return { ok: false, error: 'Network error while deleting account.' };
      }
    },
    [applyAuthenticatedUser, closeAuthView],
  );

  const handleSessionExpired = useCallback(
    (message?: string) => {
      applyAuthenticatedUser(null);
      setAuthError(message || 'Your session expired. Please sign in again.');
    },
    [applyAuthenticatedUser],
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        role,
        loading,
        isAuthenticated: Boolean(user),
        isGuest: !user,
        supabaseConfigured,
        authError,
        activeAuthView,
        openAuthView,
        closeAuthView,
        clearError,
        restoreSession,
        login,
        register,
        verifyOtp,
        resendVerification,
        forgotPassword,
        resetPasswordWithOtp,
        resetPassword,
        updateProfile,
        loginWithGoogle,
        logout,
        deleteAccount,
        handleSessionExpired,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
