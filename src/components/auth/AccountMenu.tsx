import React from 'react';
import Loader2 from 'lucide-react/dist/esm/icons/loader-2.js';
import LogIn from 'lucide-react/dist/esm/icons/log-in.js';
import { useAuth } from '../../context/AuthContext';

interface AccountMenuProps {
  onOpenProfile: () => void;
}

export const AccountMenu: React.FC<AccountMenuProps> = ({ onOpenProfile }) => {
  const { user, loading, isAuthenticated, openAuthView } = useAuth();

  if (loading) {
    return (
      <div
        data-testid="auth-loading-indicator"
        className="h-9 sm:h-10 px-3 rounded-lg glass-panel border border-white/15 flex items-center gap-1.5 text-xs text-slate-300"
      >
        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff922e]" />
        <span className="hidden sm:inline">Session...</span>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return (
      <button
        type="button"
        data-testid="btn-open-login"
        onClick={() => openAuthView('login')}
        className="h-9 sm:h-10 px-3 sm:px-3.5 rounded-lg glass-btn-dark flex items-center gap-1.5 text-xs font-semibold text-white cursor-pointer active:scale-95 transition-all whitespace-nowrap shrink-0"
      >
        <LogIn className="w-3.5 h-3.5 text-[#ff922e]" />
        <span>Sign In</span>
      </button>
    );
  }

  const initials =
    user.name
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p.charAt(0).toUpperCase())
      .join('') || 'TD';

  return (
    <button
      type="button"
      data-testid="btn-account-menu"
      onClick={onOpenProfile}
      title="Open Profile & Account Settings"
      className="h-9 sm:h-10 pl-1.5 pr-2.5 sm:pr-3 rounded-lg glass-btn-dark flex items-center gap-2 text-xs font-semibold text-white cursor-pointer active:scale-95 transition-all max-w-[175px]"
    >
      {user.avatarUrl ? (
        <img
          src={user.avatarUrl}
          alt={user.name}
          referrerPolicy="no-referrer"
          className="w-6 h-6 rounded-md object-cover border border-white/15 shrink-0"
        />
      ) : (
        <span className="w-6 h-6 rounded-md bg-[#ff5a00]/25 border border-[#ff5a00]/45 flex items-center justify-center font-display text-[11px] font-bold text-[#ffd4b0] shrink-0">
          {initials}
        </span>
      )}
      <span className="truncate">{user.name}</span>
    </button>
  );
};
