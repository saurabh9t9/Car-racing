import React, { useMemo, useState } from 'react';
import AlertCircle from 'lucide-react/dist/esm/icons/alert-circle.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import CheckCircle2 from 'lucide-react/dist/esm/icons/check-circle-2.js';
import Eye from 'lucide-react/dist/esm/icons/eye.js';
import EyeOff from 'lucide-react/dist/esm/icons/eye-off.js';
import Loader2 from 'lucide-react/dist/esm/icons/loader-2.js';
import { useAuth } from '../../context/AuthContext';
import {
  evaluatePasswordStrength,
  isValidEmailAddress,
  normalizeEmail,
} from '../../lib/authApi';
import { AuthShell, GoogleGlyph } from './AuthShell';

export const RegisterView: React.FC = () => {
  const {
    register,
    verifyOtp,
    resendVerification,
    loginWithGoogle,
    openAuthView,
    closeAuthView,
    authError,
    clearError,
  } = useAuth();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [showPolicy, setShowPolicy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);
  const visibleError = localError || authError;

  const strengthColor =
    strength.score <= 1
      ? 'bg-red-500'
      : strength.score === 2
        ? 'bg-amber-400'
        : strength.score === 3
          ? 'bg-[#079FE0]'
          : 'bg-emerald-400';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setNotice(null);
    clearError();

    const cleanName = name.trim();
    const cleanEmail = normalizeEmail(email);

    if (cleanName.length < 2) {
      setLocalError('Driver name must be at least 2 characters.');
      return;
    }
    if (!isValidEmailAddress(cleanEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }
    if (!strength.valid) {
      setLocalError('Password must be 8+ characters and include uppercase, lowercase, and a number.');
      return;
    }
    if (password !== confirmPassword) {
      setLocalError('Passwords do not match.');
      return;
    }
    if (!acceptedTerms) {
      setLocalError('Please accept the Terms and Privacy Policy before registering.');
      return;
    }

    setBusy(true);
    const res = await register({
      name: cleanName,
      email: cleanEmail,
      password,
      acceptedTerms,
    });
    setBusy(false);

    if (res.ok && res.requiresEmailVerification) {
      setVerificationEmail(res.email || cleanEmail);
      setNotice('Verification email sent. Confirm via the link in your inbox or enter your 6-digit code below.');
    }
  };

  const handleVerifySignupOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOtp = otpCode.replace(/\s+/g, '');
    if (!verificationEmail || !/^\d{6,10}$/.test(cleanOtp)) {
      setLocalError('Enter the 6-digit verification code from your inbox.');
      return;
    }
    setLocalError(null);
    clearError();
    setBusy(true);
    await verifyOtp(verificationEmail, cleanOtp, 'signup');
    setBusy(false);
  };

  const handleResend = async () => {
    if (!verificationEmail) return;
    setLocalError(null);
    setNotice(null);
    setBusy(true);
    const res = await resendVerification(verificationEmail);
    setBusy(false);
    if (res.ok) setNotice(res.message || 'Verification email resent.');
  };

  return (
    <AuthShell
      testId="register-view"
      title={verificationEmail ? 'Verify your email' : 'Create driver account'}
      subtitle={
        verificationEmail
          ? `We sent a confirmation link and 6-digit code to ${verificationEmail}.`
          : 'Register to publish custom tracks globally and claim permanent Map Codes.'
      }
      onClose={closeAuthView}
    >
      <div className="space-y-3">
        {!verificationEmail && (
          <div
            role="tablist"
            aria-label="Account mode"
            className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#090d14] border border-white/10"
          >
            <button
              type="button"
              role="tab"
              aria-selected={false}
              onClick={() => openAuthView('login')}
              className="py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center text-slate-400 hover:text-white cursor-pointer transition-colors whitespace-nowrap"
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={true}
              className="py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center glass-btn-orange-soft text-[#ffe8d6] cursor-pointer whitespace-nowrap"
            >
              Sign Up
            </button>
          </div>
        )}

        {visibleError && (
          <div
            role="alert"
            data-testid="register-error-banner"
            className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 flex items-start gap-2 text-xs text-red-200"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{visibleError}</span>
          </div>
        )}

        {notice && (
          <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 py-2 flex items-start gap-2 text-xs text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}

        {verificationEmail ? (
          <div className="space-y-3">
            <form onSubmit={(e) => void handleVerifySignupOtp(e)} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="signup-otp" className="block text-xs font-semibold text-slate-300">
                  6-Digit Verification Code
                </label>
                <input
                  id="signup-otp"
                  data-testid="input-signup-otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456"
                  className="w-full min-h-[42px] rounded-xl bg-[#090d14] border border-white/15 px-3.5 py-2 font-mono-num text-sm tracking-widest text-white focus:outline-none focus:border-[#079FE0]"
                />
              </div>

              <button
                type="submit"
                data-testid="btn-signup-otp-submit"
                disabled={busy || otpCode.replace(/\s+/g, '').length < 6}
                className="w-full min-h-[42px] rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                <span>Verify &amp; Sign In</span>
              </button>
            </form>

            <div className="flex items-center justify-between text-xs pt-1">
              <button
                type="button"
                onClick={() => void handleResend()}
                disabled={busy}
                className="font-semibold text-[#38BDF8] hover:underline cursor-pointer"
              >
                Resend verification email
              </button>
              <button
                type="button"
                onClick={() => openAuthView('login')}
                className="text-slate-300 hover:text-white cursor-pointer"
              >
                Back to Sign In
              </button>
            </div>
          </div>
        ) : (
          <>
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5" noValidate>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label htmlFor="register-name" className="block text-xs font-semibold text-slate-300">
                    Driver Name
                  </label>
                  <input
                    id="register-name"
                    type="text"
                    autoComplete="name"
                    maxLength={48}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Apex Driver"
                    className="w-full min-h-[40px] rounded-xl bg-[#090d14] border border-white/15 px-3 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="register-email" className="block text-xs font-semibold text-slate-300">
                    Email Address
                  </label>
                  <input
                    id="register-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="driver@gmail.com"
                    className="w-full min-h-[40px] rounded-xl bg-[#090d14] border border-white/15 px-3 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="register-password" className="block text-xs font-semibold text-slate-300">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="register-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="8+ chars, upper/lower & number"
                    className="w-full min-h-[40px] rounded-xl bg-[#090d14] border border-white/15 pl-3 pr-10 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {/* Live Password Strength Meter */}
                {password.length > 0 && (
                  <div className="pt-0.5 space-y-1" data-testid="password-strength-meter">
                    <div className="grid grid-cols-4 gap-1">
                      {[1, 2, 3, 4].map((step) => (
                        <div
                          key={step}
                          className={`h-1 rounded-full transition-colors ${
                            strength.score >= step ? strengthColor : 'bg-white/10'
                          }`}
                        />
                      ))}
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>Strength: {strength.label}</span>
                      <span className="flex items-center gap-2">
                        <span className={strength.checks.minLength ? 'text-emerald-400' : ''}>8+ chars</span>
                        <span className={strength.checks.hasUpper && strength.checks.hasLower ? 'text-emerald-400' : ''}>Aa</span>
                        <span className={strength.checks.hasNumber ? 'text-emerald-400' : ''}>0-9</span>
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label htmlFor="register-confirm" className="block text-xs font-semibold text-slate-300">
                  Confirm Password
                </label>
                <input
                  id="register-confirm"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full min-h-[40px] rounded-xl bg-[#090d14] border border-white/15 px-3 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
                />
              </div>

              <div className="space-y-1">
                <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => setAcceptedTerms(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-[#ff5a00] cursor-pointer shrink-0"
                  />
                  <span>
                    I agree to the{' '}
                    <button
                      type="button"
                      onClick={() => setShowPolicy((v) => !v)}
                      className="text-[#38BDF8] hover:underline cursor-pointer"
                    >
                      Terms of Service &amp; Privacy Policy
                    </button>
                    .
                  </span>
                </label>

                {showPolicy && (
                  <div className="rounded-lg bg-[#090d14] border border-white/10 p-2 text-[11px] text-slate-400 leading-relaxed space-y-1">
                    <p>
                      <strong className="text-slate-200">Privacy &amp; Session Security:</strong> Your email and unique driver ID are used solely for authentication and attributing published tracks. Sessions use encrypted HTTP-only cookies without browser token storage.
                    </p>
                    <p>
                      <strong className="text-slate-200">Community Tracks:</strong> Published circuits receive a permanent Map Code and may be moderated by administrators if needed.
                    </p>
                  </div>
                )}
              </div>

              <button
                type="submit"
                data-testid="btn-register-submit"
                disabled={busy}
                className="w-full min-h-[42px] rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {busy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Creating account...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Create Account</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>

            <div className="relative flex items-center gap-3 py-0.5">
              <div className="flex-1 h-px bg-white/10" />
              <span className="text-[11px] font-medium text-slate-400">or</span>
              <div className="flex-1 h-px bg-white/10" />
            </div>

            <button
              type="button"
              data-testid="btn-google-register"
              onClick={() => loginWithGoogle('/')}
              disabled={busy}
              className="w-full min-h-[42px] rounded-xl glass-btn-dark text-sm font-semibold text-white flex items-center justify-center gap-2.5 cursor-pointer"
            >
              <GoogleGlyph />
              <span>Continue with Google</span>
            </button>

            <div className="flex items-center justify-between pt-2 border-t border-white/10 text-xs">
              <button
                type="button"
                data-testid="link-to-login"
                onClick={() => openAuthView('login')}
                className="text-slate-300 hover:text-white cursor-pointer"
              >
                Already registered? <span className="font-semibold text-[#ff922e] hover:underline">Sign in</span>
              </button>
              <button
                type="button"
                onClick={closeAuthView}
                className="text-slate-400 hover:text-white font-medium cursor-pointer"
              >
                Play as Guest
              </button>
            </div>
          </>
        )}
      </div>
    </AuthShell>
  );
};
