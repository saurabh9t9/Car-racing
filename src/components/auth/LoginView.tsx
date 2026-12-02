import React, { useState } from 'react';
import AlertCircle from 'lucide-react/dist/esm/icons/alert-circle.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import CheckCircle2 from 'lucide-react/dist/esm/icons/check-circle-2.js';
import Eye from 'lucide-react/dist/esm/icons/eye.js';
import EyeOff from 'lucide-react/dist/esm/icons/eye-off.js';
import Loader2 from 'lucide-react/dist/esm/icons/loader-2.js';
import { useAuth } from '../../context/AuthContext';
import { isValidEmailAddress, normalizeEmail } from '../../lib/authApi';
import { AuthShell, GoogleGlyph } from './AuthShell';

export const LoginView: React.FC = () => {
  const {
    login,
    resendVerification,
    loginWithGoogle,
    openAuthView,
    closeAuthView,
    authError,
    clearError,
    supabaseConfigured,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const visibleError = localError || authError;

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setNotice(null);
    clearError();
    setNeedsVerification(false);

    const trimmedEmail = normalizeEmail(email);
    if (!isValidEmailAddress(trimmedEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setLocalError('Please enter your password.');
      return;
    }

    setBusy(true);
    const res = await login(trimmedEmail, password, rememberMe);
    setBusy(false);
    if (!res.ok) {
      if (res.needsVerification) setNeedsVerification(true);
    }
  };

  const handleResendVerification = async () => {
    const trimmedEmail = normalizeEmail(email);
    if (!isValidEmailAddress(trimmedEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }
    setBusy(true);
    const res = await resendVerification(trimmedEmail);
    setBusy(false);
    if (res.ok) {
      setNotice(res.message || 'Verification email sent.');
    }
  };

  return (
    <AuthShell
      testId="login-view"
      title="Welcome back"
      subtitle="Sign in or create a driver account to publish tracks and save your garage."
      onClose={closeAuthView}
    >
      <div className="space-y-4 short-landscape:space-y-2.5">
        {/* Top Auth Switcher: Sign In vs Sign Up */}
        <div
          role="tablist"
          aria-label="Account mode"
          className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#090d14] border border-white/10"
        >
          <button
            type="button"
            role="tab"
            aria-selected={true}
            data-testid="tab-auth-signin"
            className="py-2 short-landscape:py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center glass-btn-orange-soft text-[#ffe8d6] cursor-pointer whitespace-nowrap"
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={false}
            data-testid="tab-auth-signup"
            onClick={() => openAuthView('register')}
            className="py-2 short-landscape:py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center text-slate-400 hover:text-white cursor-pointer transition-colors whitespace-nowrap"
          >
            Sign Up
          </button>
        </div>

        {!supabaseConfigured && (
          <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 leading-relaxed">
            Supabase environment keys are not configured on this server yet. You can continue playing in Guest Mode until credentials are added.
          </div>
        )}

        {visibleError && (
          <div
            role="alert"
            data-testid="auth-error-banner"
            className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2.5 flex items-start gap-2 text-xs text-red-200"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <div className="flex-1 space-y-1.5">
              <p>{visibleError}</p>
              {needsVerification && (
                <button
                  type="button"
                  onClick={() => void handleResendVerification()}
                  disabled={busy}
                  className="text-[11px] font-semibold text-[#ffb238] hover:underline cursor-pointer"
                >
                  Resend verification email
                </button>
              )}
            </div>
          </div>
        )}

        {notice && (
          <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 py-2.5 flex items-start gap-2 text-xs text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}

        <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-3 short-landscape:space-y-2" noValidate>
          <div className="grid grid-cols-1 short-landscape:grid-cols-2 gap-3 short-landscape:gap-2.5">
            <div className="space-y-1">
              <label htmlFor="login-email" className="block text-xs font-semibold text-slate-300">
                Email Address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="driver@gmail.com"
                className="w-full min-h-[44px] short-landscape:min-h-[38px] rounded-xl bg-[#090d14] border border-white/15 px-3.5 py-2 short-landscape:py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor="login-password" className="block text-xs font-semibold text-slate-300">
                  Password
                </label>
                <button
                  type="button"
                  data-testid="link-forgot-password"
                  onClick={() => openAuthView('forgot-password')}
                  className="text-xs font-medium text-[#38BDF8] hover:text-white hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full min-h-[44px] short-landscape:min-h-[38px] rounded-xl bg-[#090d14] border border-white/15 pl-3.5 pr-11 py-2 short-landscape:py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer py-0.5">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="w-4 h-4 rounded accent-[#ff5a00] cursor-pointer"
            />
            <span>Keep me signed in</span>
          </label>

          <div className="grid grid-cols-1 short-landscape:grid-cols-2 gap-2.5">
            <button
              type="submit"
              data-testid="btn-login-submit"
              disabled={busy}
              className="w-full min-h-[44px] short-landscape:min-h-[38px] rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition-all"
            >
              {busy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Signing in...</span>
                </>
              ) : (
                <>
                  <span>Sign In</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>

            <button
              type="button"
              data-testid="btn-google-signin"
              onClick={() => loginWithGoogle('/')}
              disabled={busy}
              className="w-full min-h-[44px] short-landscape:min-h-[38px] rounded-xl glass-btn-dark text-sm font-semibold text-white flex items-center justify-center gap-2.5 cursor-pointer transition-all"
            >
              <GoogleGlyph />
              <span>Sign in with Google</span>
            </button>
          </div>
        </form>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10 text-xs">
          <button
            type="button"
            data-testid="link-to-register"
            onClick={() => openAuthView('register')}
            className="text-slate-300 hover:text-white cursor-pointer"
          >
            New to Turbo Drifter? <span className="font-semibold text-[#ff922e] hover:underline">Create account</span>
          </button>

          <button
            type="button"
            data-testid="btn-continue-guest"
            onClick={closeAuthView}
            className="text-slate-400 hover:text-white font-medium cursor-pointer shrink-0"
          >
            Play as Guest
          </button>
        </div>
      </div>
    </AuthShell>
  );
};
