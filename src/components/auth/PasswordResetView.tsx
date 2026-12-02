import React, { useMemo, useState } from 'react';
import AlertCircle from 'lucide-react/dist/esm/icons/alert-circle.js';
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
import { AuthShell } from './AuthShell';

interface PasswordResetViewProps {
  mode: 'forgot' | 'reset';
}

export const PasswordResetView: React.FC<PasswordResetViewProps> = ({ mode }) => {
  const {
    forgotPassword,
    resetPasswordWithOtp,
    resetPassword,
    openAuthView,
    closeAuthView,
    authError,
    clearError,
    isAuthenticated,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [showOtpResetFields, setShowOtpResetFields] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [resetCompleted, setResetCompleted] = useState(false);

  const strength = useMemo(() => evaluatePasswordStrength(newPassword), [newPassword]);
  const visibleError = localError || authError;

  const strengthColor =
    strength.score <= 1
      ? 'bg-red-500'
      : strength.score === 2
        ? 'bg-amber-400'
        : strength.score === 3
          ? 'bg-[#079FE0]'
          : 'bg-emerald-400';

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSuccessMsg(null);
    clearError();

    const cleanEmail = normalizeEmail(email);
    if (!isValidEmailAddress(cleanEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }

    setBusy(true);
    const res = await forgotPassword(cleanEmail);
    setBusy(false);
    if (res.ok) {
      setEmail(cleanEmail);
      setShowOtpResetFields(true);
      setSuccessMsg(
        res.message ||
          `We sent a 6-digit code and a recovery link to ${cleanEmail}. Enter the code below or click the email link.`,
      );
    }
  };

  const handleResendResetEmail = async () => {
    setLocalError(null);
    setSuccessMsg(null);
    clearError();

    const cleanEmail = normalizeEmail(email);
    if (!isValidEmailAddress(cleanEmail)) {
      setLocalError('Enter your account email address first.');
      return;
    }

    setBusy(true);
    const res = await forgotPassword(cleanEmail);
    setBusy(false);
    if (res.ok) {
      setSuccessMsg(`Fresh 6-digit reset code and recovery link sent to ${cleanEmail}.`);
    }
  };

  const handleOtpResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSuccessMsg(null);
    clearError();

    const cleanEmail = normalizeEmail(email);
    const cleanOtp = otpCode.replace(/\s+/g, '');

    if (!isValidEmailAddress(cleanEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }
    if (!/^\d{6,10}$/.test(cleanOtp)) {
      setLocalError('Please enter the 6-digit reset code from your email.');
      return;
    }
    if (!strength.valid) {
      setLocalError('Password must be 8+ characters with uppercase, lowercase, and a number.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError('Passwords do not match.');
      return;
    }

    setBusy(true);
    const res = await resetPasswordWithOtp(cleanEmail, cleanOtp, newPassword);
    setBusy(false);
    if (res.ok) {
      setResetCompleted(true);
      setSuccessMsg(res.message || 'Password updated! You are now signed in.');
      setOtpCode('');
      setNewPassword('');
      setConfirmPassword('');
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSuccessMsg(null);
    clearError();

    if (!isAuthenticated) {
      setLocalError('Your recovery link has expired. Request a fresh reset code or link.');
      return;
    }
    if (!strength.valid) {
      setLocalError('Password must be 8+ characters with uppercase, lowercase, and a number.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError('Passwords do not match.');
      return;
    }

    setBusy(true);
    const res = await resetPassword(newPassword);
    setBusy(false);
    if (res.ok) {
      setResetCompleted(true);
      setSuccessMsg(res.message || 'Password updated! You can now continue racing.');
      setNewPassword('');
      setConfirmPassword('');
    }
  };

  const renderPasswordFields = (idPrefix: string) => (
    <>
      <div className="space-y-1">
        <label htmlFor={`${idPrefix}-new-password`} className="block text-xs font-semibold text-slate-300">
          New Password
        </label>
        <div className="relative">
          <input
            id={`${idPrefix}-new-password`}
            data-testid={`input-${idPrefix}-new-password`}
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="8+ chars, upper/lower & number"
            className="w-full min-h-[42px] rounded-xl bg-[#090d14] border border-white/15 pl-3.5 pr-11 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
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
        {newPassword.length > 0 && (
          <div className="pt-0.5 space-y-1">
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
              <span>Strength: <span className="text-slate-200 font-medium">{strength.label}</span></span>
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
        <label htmlFor={`${idPrefix}-confirm-password`} className="block text-xs font-semibold text-slate-300">
          Confirm New Password
        </label>
        <input
          id={`${idPrefix}-confirm-password`}
          data-testid={`input-${idPrefix}-confirm-password`}
          type={showPassword ? 'text' : 'password'}
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder="Re-enter new password"
          className="w-full min-h-[42px] rounded-xl bg-[#090d14] border border-white/15 px-3.5 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
        />
      </div>
    </>
  );

  return (
    <AuthShell
      testId={mode === 'forgot' ? 'forgot-password-view' : 'reset-password-view'}
      title={
        resetCompleted
          ? 'Password updated'
          : mode === 'forgot'
            ? 'Reset your password'
            : 'Choose a new password'
      }
      subtitle={
        resetCompleted
          ? 'Your Turbo Drifter account password has been changed.'
          : mode === 'forgot'
            ? showOtpResetFields
              ? 'Enter the 6-digit code from your email and choose a new password, or click the reset link in your inbox.'
              : 'Enter your account email and we will send both a 6-digit reset code and a recovery link.'
            : 'Create a strong new password for your Turbo Drifter driver account.'
      }
      onClose={closeAuthView}
    >
      <div className="space-y-3.5">
        {visibleError && (
          <div
            role="alert"
            data-testid="password-reset-error-banner"
            className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2.5 flex items-start gap-2 text-xs text-red-200"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{visibleError}</span>
          </div>
        )}

        {successMsg && (
          <div
            data-testid="password-reset-success-banner"
            className="rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 py-2.5 flex items-start gap-2 text-xs text-emerald-200"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
        )}

        {resetCompleted ? (
          <button
            type="button"
            data-testid="btn-reset-continue"
            onClick={closeAuthView}
            className="w-full min-h-[44px] rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Continue to Turbo Drifter</span>
          </button>
        ) : mode === 'forgot' ? (
          showOtpResetFields ? (
            <form onSubmit={(e) => void handleOtpResetSubmit(e)} className="space-y-3" noValidate>
              <div className="space-y-1">
                <label htmlFor="forgot-email" className="block text-xs font-semibold text-slate-300">
                  Email Address
                </label>
                <input
                  id="forgot-email"
                  data-testid="input-forgot-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="driver@gmail.com"
                  className="w-full min-h-[40px] rounded-xl bg-[#090d14] border border-white/15 px-3.5 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="forgot-otp" className="block text-xs font-semibold text-slate-300">
                    6-Digit Reset Code
                  </label>
                  <button
                    type="button"
                    data-testid="btn-forgot-resend"
                    onClick={() => void handleResendResetEmail()}
                    disabled={busy}
                    className="text-[11px] font-semibold text-[#38BDF8] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    Resend code &amp; link
                  </button>
                </div>
                <input
                  id="forgot-otp"
                  data-testid="input-forgot-otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456"
                  className="w-full min-h-[42px] rounded-xl bg-[#090d14] border border-white/15 px-3.5 py-2 font-mono-num text-sm tracking-widest text-white placeholder:text-slate-500 focus:outline-none focus:border-[#079FE0]"
                />
              </div>

              {renderPasswordFields('forgot')}

              <button
                type="submit"
                data-testid="btn-forgot-otp-reset"
                disabled={busy}
                className="w-full min-h-[44px] rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                <span>Verify Code &amp; Update Password</span>
              </button>
            </form>
          ) : (
            <div className="space-y-3">
              <form onSubmit={(e) => void handleForgotSubmit(e)} className="space-y-3" noValidate>
                <div className="space-y-1">
                  <label htmlFor="forgot-email" className="block text-xs font-semibold text-slate-300">
                    Email Address
                  </label>
                  <input
                    id="forgot-email"
                    data-testid="input-forgot-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="driver@gmail.com"
                    className="w-full min-h-[44px] rounded-xl bg-[#090d14] border border-white/15 px-3.5 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff5a00]"
                  />
                </div>

                <button
                  type="submit"
                  data-testid="btn-forgot-submit"
                  disabled={busy}
                  className="w-full min-h-[44px] rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>Send 6-Digit Code &amp; Reset Link</span>
                </button>
              </form>

              <div className="text-center">
                <button
                  type="button"
                  data-testid="btn-already-have-reset-code"
                  onClick={() => {
                    setLocalError(null);
                    clearError();
                    setShowOtpResetFields(true);
                  }}
                  className="text-xs font-medium text-[#38BDF8] hover:text-white hover:underline cursor-pointer"
                >
                  Already have a 6-digit reset code?
                </button>
              </div>
            </div>
          )
        ) : (
          <form onSubmit={(e) => void handleResetSubmit(e)} className="space-y-3" noValidate>
            {renderPasswordFields('reset')}

            <button
              type="submit"
              data-testid="btn-reset-submit"
              disabled={busy}
              className="w-full min-h-[44px] rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>Update Password</span>
            </button>

            {!isAuthenticated && (
              <div className="text-center pt-1">
                <button
                  type="button"
                  data-testid="btn-request-fresh-reset"
                  onClick={() => openAuthView('forgot-password')}
                  className="text-xs font-medium text-[#38BDF8] hover:text-white hover:underline cursor-pointer"
                >
                  Request a fresh code or recovery link
                </button>
              </div>
            )}
          </form>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-white/10 text-xs">
          <button
            type="button"
            data-testid="link-back-login"
            onClick={() => openAuthView('login')}
            className="text-slate-300 hover:text-white cursor-pointer"
          >
            Back to Sign In
          </button>
          <button
            type="button"
            onClick={closeAuthView}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            Return Home
          </button>
        </div>
      </div>
    </AuthShell>
  );
};
