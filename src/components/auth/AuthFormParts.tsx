import React from 'react';
import AlertCircle from 'lucide-react/dist/esm/icons/alert-circle.js';
import CheckCircle2 from 'lucide-react/dist/esm/icons/check-circle-2.js';
import type { PasswordStrengthResult } from '../../shared/validation';

interface AuthBannerProps {
  variant: 'error' | 'success';
  message: string;
  testId?: string;
  compact?: boolean;
}

export const AuthBanner: React.FC<AuthBannerProps> = ({
  variant,
  message,
  testId,
  compact = false,
}) => {
  const padding = compact ? 'px-3 py-2' : 'px-3 py-2.5';
  if (variant === 'error') {
    return (
      <div
        role="alert"
        data-testid={testId}
        className={`rounded-lg border border-red-500/40 bg-red-500/15 ${padding} flex items-start gap-2 text-xs text-red-200`}
      >
        <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
        <span>{message}</span>
      </div>
    );
  }
  return (
    <div
      data-testid={testId}
      className={`rounded-lg border border-emerald-500/35 bg-emerald-500/12 ${padding} flex items-start gap-2 text-xs text-emerald-200`}
    >
      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
      <span>{message}</span>
    </div>
  );
};

interface PasswordStrengthMeterProps {
  password: string;
  strength: PasswordStrengthResult;
  testId?: string;
}

export const PasswordStrengthMeter: React.FC<PasswordStrengthMeterProps> = ({
  password,
  strength,
  testId,
}) => {
  if (password.length === 0) return null;

  const strengthColor =
    strength.score <= 1
      ? 'bg-red-500'
      : strength.score === 2
        ? 'bg-amber-400'
        : strength.score === 3
          ? 'bg-[#079FE0]'
          : 'bg-emerald-400';

  return (
    <div className="pt-0.5 space-y-1" data-testid={testId}>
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
        <span>
          Strength: <span className="text-slate-200 font-medium">{strength.label}</span>
        </span>
        <span className="flex items-center gap-2">
          <span className={strength.checks.minLength ? 'text-emerald-400' : ''}>8+ chars</span>
          <span className={strength.checks.hasUpper && strength.checks.hasLower ? 'text-emerald-400' : ''}>
            Aa
          </span>
          <span className={strength.checks.hasNumber ? 'text-emerald-400' : ''}>0-9</span>
        </span>
      </div>
    </div>
  );
};
