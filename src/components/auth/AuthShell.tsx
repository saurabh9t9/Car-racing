import React from 'react';
import X from 'lucide-react/dist/esm/icons/x.js';

interface AuthShellProps {
  title: string;
  subtitle: string;
  testId: string;
  onClose: () => void;
  children: React.ReactNode;
}

export const TurboDrifterBrandMark: React.FC<{ compact?: boolean }> = ({ compact = false }) => (
  <div className="flex items-center gap-2.5">
    <svg
      viewBox="0 0 120 22"
      className={compact ? 'w-14 h-auto shrink-0' : 'w-16 h-auto shrink-0'}
      aria-hidden="true"
    >
      <polygon points="2,4 52,4 42,18 0,18" fill="#FF321E" />
      <polygon points="58,4 88,4 78,18 48,18" fill="#079FE0" />
      <polygon points="94,4 110,4 100,18 84,18" fill="#F5F5F5" opacity="0.95" />
    </svg>
    <span className="font-display text-lg sm:text-xl font-extrabold tracking-wide text-white whitespace-nowrap">
      Turbo <span className="text-[#FF321E]">Drifter</span>
    </span>
  </div>
);

export const GoogleGlyph: React.FC = () => (
  <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
    <path
      fill="#EA4335"
      d="M12 10.2v3.9h5.5c-.2 1.2-1.4 3.6-5.5 3.6-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3 14.7 2 12 2 6.5 2 2 6.5 2 12s4.5 10 10 10c5.8 0 9.6-4.1 9.6-9.8 0-.7-.1-1.2-.2-2H12z"
    />
    <path
      fill="#34A853"
      d="M3.2 7.3l3.2 2.3C7.3 7.8 9.5 6 12 6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3 14.7 2 12 2 8.2 2 4.9 4.2 3.2 7.3z"
    />
    <path
      fill="#FBBC05"
      d="M12 22c2.6 0 4.9-.9 6.5-2.4l-3-2.5c-.8.6-1.9 1-3.5 1-2.6 0-4.9-1.8-5.7-4.2l-3.2 2.5C4.8 19.7 8.1 22 12 22z"
    />
    <path
      fill="#4285F4"
      d="M21.6 12.2c0-.7-.1-1.2-.2-2H12v3.9h5.5c-.3 1.3-1.1 2.4-2 3.1l3 2.5c1.8-1.6 3.1-4.1 3.1-7.5z"
    />
  </svg>
);

export const AuthShell: React.FC<AuthShellProps> = ({
  title,
  subtitle,
  testId,
  onClose,
  children,
}) => {
  return (
    <div
      data-testid={testId}
      className="fixed inset-0 z-[70] glass-fullscreen overflow-y-auto px-[max(0.75rem,calc(var(--safe-left)+0.5rem))] pr-[max(0.75rem,calc(var(--safe-right)+0.5rem))] py-[max(0.75rem,calc(var(--safe-top)+0.4rem))] sm:p-4 flex flex-col items-center"
    >
      <div className="w-full max-w-[432px] short-landscape:max-w-[540px] my-auto max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-2xl glass-panel border border-white/15 p-4 sm:p-5 short-landscape:p-3.5 shadow-[0_24px_64px_rgba(0,0,0,0.62)] transition-all duration-200">
        <div className="flex items-start justify-between gap-3 pb-3 short-landscape:pb-2 border-b border-white/10">
          <div className="space-y-0.5 min-w-0">
            <TurboDrifterBrandMark compact />
            <h1 className="font-display text-lg sm:text-xl short-landscape:text-base font-bold text-white tracking-tight pt-0.5">
              {title}
            </h1>
            <p className="text-xs text-slate-400 leading-snug short-landscape:text-[11px]">{subtitle}</p>
          </div>

          <button
            type="button"
            data-testid="btn-auth-close"
            onClick={onClose}
            aria-label="Continue as Guest"
            className="w-8 h-8 rounded-lg glass-btn-subtle flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="pt-3.5 short-landscape:pt-2.5">{children}</div>
      </div>
    </div>
  );
};
