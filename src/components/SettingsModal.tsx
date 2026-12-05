import React, { useCallback, useEffect, useState } from 'react';
import AlertCircle from 'lucide-react/dist/esm/icons/alert-circle.js';
import Box from 'lucide-react/dist/esm/icons/box.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import Copy from 'lucide-react/dist/esm/icons/copy.js';
import Eye from 'lucide-react/dist/esm/icons/eye.js';
import EyeOff from 'lucide-react/dist/esm/icons/eye-off.js';
import KeyRound from 'lucide-react/dist/esm/icons/key-round.js';
import Loader2 from 'lucide-react/dist/esm/icons/loader-2.js';
import LogIn from 'lucide-react/dist/esm/icons/log-in.js';
import LogOut from 'lucide-react/dist/esm/icons/log-out.js';
import MapIcon from 'lucide-react/dist/esm/icons/map.js';
import Monitor from 'lucide-react/dist/esm/icons/monitor.js';
import Music from 'lucide-react/dist/esm/icons/music.js';
import Pencil from 'lucide-react/dist/esm/icons/pencil.js';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Trash2 from 'lucide-react/dist/esm/icons/trash-2.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import Volume2 from 'lucide-react/dist/esm/icons/volume-2.js';
import VolumeX from 'lucide-react/dist/esm/icons/volume-x.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/authApi';
import {
  deleteCustomGlbModel,
  listCustomGlbModels,
  type ImportedCustomGlbItem,
} from '../game/customModels';
import {
  AUDIO_CHANNELS,
  type AudioChannelId,
  type AudioMixSettings,
} from '../shared/audioSettings';
import {
  GRAPHICS_QUALITY_SPECS,
  type GraphicsQuality,
} from '../shared/graphicsQuality';
import {
  formatPerfDetailRows,
  type PerformanceTelemetrySnapshot,
} from '../shared/perfTelemetry';
import type { TrackDefinition } from '../shared/types';
import type { SavedProject } from '../trackBuilder/types/track';
import {
  deleteLocalStudioDraft,
  loadLocalStudioDrafts,
  unlinkPublishedTrackFromDrafts,
} from '../trackBuilder/utils/localDrafts';

interface GraphicsSettingsSectionProps {
  graphicsQuality: GraphicsQuality;
  onChangeGraphicsQuality: (quality: GraphicsQuality) => void;
  perfTelemetry: PerformanceTelemetrySnapshot;
}

export const GraphicsSettingsSection: React.FC<GraphicsSettingsSectionProps> = ({
  graphicsQuality,
  onChangeGraphicsQuality,
  perfTelemetry,
}) => {
  const detailRows = formatPerfDetailRows(perfTelemetry);
  const activeSpec =
    GRAPHICS_QUALITY_SPECS.find((s) => s.id === graphicsQuality) ?? GRAPHICS_QUALITY_SPECS[0];

  return (
    <div className="h-full min-h-0 flex flex-col justify-start gap-2.5 sm:gap-3.5 md:grid md:grid-cols-12 md:gap-4 md:items-stretch short-landscape:grid short-landscape:grid-cols-12 short-landscape:gap-3 short-landscape:items-stretch">
      {/* Graphics Quality Presets + Specifications */}
      <div className="md:col-span-7 short-landscape:col-span-7 flex flex-col gap-1.5 sm:gap-2 min-h-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Monitor className="w-3.5 h-3.5 text-[#ff922e]" />
            <span className="text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-slate-200">
              Graphics Quality &amp; Specs
            </span>
          </div>
          <span className="text-[11px] font-mono-num text-[#ffb238] font-semibold">
            {activeSpec.label}
          </span>
        </div>

        <div
          className="grid grid-cols-1 gap-1.5 short-landscape:gap-1"
          role="group"
          aria-label="Graphics Quality"
        >
          {GRAPHICS_QUALITY_SPECS.map((spec) => {
            const active = graphicsQuality === spec.id;
            return (
              <button
                key={spec.id}
                type="button"
                data-testid={`graphics-option-${spec.id.toLowerCase()}`}
                aria-pressed={active}
                onClick={() => onChangeGraphicsQuality(spec.id)}
                className={`w-full text-left rounded-lg px-2.5 py-1.5 sm:px-3 sm:py-2 short-landscape:py-1 transition-all cursor-pointer active:scale-[0.99] flex items-center justify-between gap-2 ${
                  active
                    ? 'glass-btn-orange-soft text-white'
                    : 'glass-btn-subtle text-slate-300 hover:text-white'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-display text-xs sm:text-[13px] short-landscape:text-[11px] font-bold tracking-wide ${
                        active ? 'text-[#ffe8d6]' : 'text-white'
                      }`}
                    >
                      {spec.label}
                    </span>
                    <span className="text-[9.5px] sm:text-[10px] short-landscape:text-[9.5px] font-mono-num text-[#ffb238]/90 truncate">
                      {spec.resolution} · {spec.shadows}
                    </span>
                  </div>
                  <div className="text-[9.5px] sm:text-[10.5px] short-landscape:text-[9px] text-slate-300/90 truncate mt-0.5 short-landscape:mt-0">
                    {spec.scenery} · {spec.opponents} · {spec.particles}
                  </div>
                </div>
                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                    active
                      ? 'bg-[#ff5a00]/25 border-[#ff922e] text-[#ffe8d6]'
                      : 'border-white/15 bg-white/5 text-transparent'
                  }`}
                >
                  <Check className="w-3 h-3" />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* System Details anchored cleanly beside options on desktop/landscape and below on portrait */}
      <div className="md:col-span-5 short-landscape:col-span-5 flex flex-col justify-start md:justify-between short-landscape:justify-between min-h-0">
        <div className="space-y-1.5 md:h-full md:flex md:flex-col short-landscape:h-full short-landscape:flex short-landscape:flex-col">
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-slate-200">
              System Details
            </span>
            <span className="text-[10px] font-mono-num text-slate-400">Live Telemetry</span>
          </div>
          <div
            data-testid="settings-perf-details"
            className="rounded-xl glass-panel border border-white/12 px-2.5 sm:px-3.5 py-2 sm:py-2.5 short-landscape:py-2 md:flex-1 short-landscape:flex-1 flex flex-col justify-between font-mono-num text-[10px] sm:text-[11px] short-landscape:text-[9.5px] leading-snug space-y-1 short-landscape:space-y-0.5"
          >
            {detailRows.map((row) => (
              <div key={row.label} className="flex items-baseline justify-between gap-2">
                <span className="text-slate-400 shrink-0">{row.label}</span>
                <span className="text-slate-100 text-right truncate">{row.value}</span>
              </div>
            ))}
            <p className="pt-1 text-[9.5px] short-landscape:text-[9px] text-slate-400 border-t border-white/10">
              GPU memory is not exposed by renderer.info.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

interface MusicSettingsSectionProps {
  audioMix: AudioMixSettings;
  muted: boolean;
  onChangeChannelVolume: (channel: AudioChannelId, volume: number) => void;
  onToggleMute: () => void;
}

export const MusicSettingsSection: React.FC<MusicSettingsSectionProps> = ({
  audioMix,
  muted,
  onChangeChannelVolume,
  onToggleMute,
}) => {
  return (
    <div className="h-full min-h-0 flex flex-col gap-2 sm:gap-3 short-landscape:gap-1.5">
      {/* Audio Overview + Global Mute Toggle */}
      <div className="flex items-center justify-between gap-2.5 rounded-xl glass-panel border border-white/12 px-3 py-2 sm:px-4 sm:py-2.5 short-landscape:py-1.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Music className="w-4 h-4 text-[#ff922e] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-semibold text-white truncate">
              Audio Channels &amp; Sound Mix
            </div>
            <div className="text-[10px] sm:text-[11px] text-slate-400 truncate">
              Master, music, engine, effects &amp; weather soundscape
            </div>
          </div>
        </div>

        <button
          type="button"
          data-testid="settings-mute-toggle"
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute audio' : 'Mute audio'}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer active:scale-95 shrink-0 ${
            muted ? 'glass-btn-dark text-slate-300' : 'glass-btn-orange-soft text-[#ffe8d6]'
          }`}
        >
          {muted ? (
            <>
              <VolumeX className="w-3.5 h-3.5 text-[#ff4d2e]" />
              <span>Muted</span>
            </>
          ) : (
            <>
              <Volume2 className="w-3.5 h-3.5 text-[#ffb238]" />
              <span>Active</span>
            </>
          )}
        </button>
      </div>

      {/* All 5 Sound Channels (Master full-width + 2x2 grid on tablet/desktop/landscape) */}
      <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar pr-0.5">
        <div className="grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-2 short-landscape:grid-cols-2 gap-1.5 sm:gap-2.5 short-landscape:gap-1.5">
          {AUDIO_CHANNELS.map((ch) => {
            const rawValue = audioMix[ch.id];
            const effectiveValue = muted ? 0 : rawValue;
            const displayValue = ch.id === 'master' && muted ? 0 : rawValue;
            const pct = Math.round(displayValue * 100);
            const sliderTestId =
              ch.id === 'master' ? 'settings-volume-slider' : `settings-channel-slider-${ch.id}`;
            const valueTestId =
              ch.id === 'master' ? 'settings-volume-value' : `settings-channel-value-${ch.id}`;
            const isMaster = ch.id === 'master';

            return (
              <div
                key={ch.id}
                className={`rounded-xl glass-panel border border-white/12 px-3 py-1.5 sm:px-3.5 sm:py-2.5 short-landscape:px-2.5 short-landscape:py-1.5 flex flex-col justify-between gap-1 ${
                  isMaster ? 'min-[420px]:col-span-2 sm:col-span-2 short-landscape:col-span-2' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 text-[11.5px] sm:text-[13px] short-landscape:text-[11px] font-semibold text-white truncate">
                    {ch.label}
                  </div>
                  <span
                    data-testid={valueTestId}
                    className="text-[11px] sm:text-xs font-mono-num font-bold text-[#ffb238] tabular-nums shrink-0"
                  >
                    {pct}%
                  </span>
                </div>

                <div className="relative h-5 sm:h-6 short-landscape:h-5 flex items-center">
                  <div className="absolute inset-x-0 h-2 rounded-full bg-white/12 overflow-hidden pointer-events-none">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#ff4d2e] via-[#ff7a18] to-[#ffb238]"
                      style={{ width: `${Math.round(effectiveValue * 100)}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    data-testid={sliderTestId}
                    min={0}
                    max={1}
                    step={0.01}
                    value={displayValue}
                    onChange={(e) => onChangeChannelVolume(ch.id, Number(e.target.value))}
                    aria-label={ch.label}
                    className="relative z-10 w-full smooth-volume-slider cursor-pointer"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return 'GLB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CustomGlbModelsSection: React.FC = () => {
  const [models, setModels] = useState<ImportedCustomGlbItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  const loadModels = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listCustomGlbModels();
      setModels(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadModels();
    const handleChange = () => {
      void loadModels();
    };
    window.addEventListener('turbo-drifter:custom-glb-changed', handleChange);
    return () => {
      window.removeEventListener('turbo-drifter:custom-glb-changed', handleChange);
    };
  }, [loadModels]);

  const handleDelete = async (key: string) => {
    setDeletingKey(key);
    try {
      await deleteCustomGlbModel(key);
      setModels((prev) => prev.filter((item) => item.key !== key));
      window.dispatchEvent(new CustomEvent('turbo-drifter:custom-glb-changed'));
    } finally {
      setDeletingKey(null);
    }
  };

  return (
    <div className="h-full min-h-0 flex flex-col gap-2.5 sm:gap-3 overflow-hidden">
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Box className="w-3.5 h-3.5 text-[#ff922e] shrink-0" />
          <span className="text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-slate-200 truncate">
            Imported Models
          </span>
        </div>
        <span className="text-[10px] sm:text-[11px] font-mono-num text-[#ffb238] shrink-0">
          {models.length} {models.length === 1 ? 'model' : 'models'}
        </span>
      </div>

      {loading ? (
        <div className="flex-1 min-h-0 rounded-xl glass-panel border border-white/12 flex items-center justify-center p-4 text-center">
          <span className="text-xs text-slate-300">Loading imported GLB models...</span>
        </div>
      ) : models.length === 0 ? (
        <div
          data-testid="custom-glb-empty"
          className="flex-1 min-h-0 rounded-xl glass-panel border border-white/12 flex flex-col items-center justify-center gap-2.5 p-4 text-center"
        >
          <div className="w-11 h-11 rounded-xl bg-[#ff7a18]/15 border border-[#ff922e]/30 flex items-center justify-center text-[#ffb238]">
            <Box className="w-5 h-5" />
          </div>
          <p className="text-xs sm:text-sm font-semibold text-white">
            No custom GLB models imported
          </p>
          <p className="text-[10px] sm:text-xs text-slate-400 max-w-xs leading-relaxed">
            Imported GLB thumbnails will appear here in a grid and can be deleted anytime.
          </p>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <div
            data-testid="custom-glb-grid"
            className="grid grid-cols-1 min-[380px]:grid-cols-2 md:grid-cols-3 short-landscape:grid-cols-3 gap-2 sm:gap-3 short-landscape:gap-2 items-stretch content-start overflow-hidden"
          >
            {models.map((item) => {
              const isDeleting = deletingKey === item.key;
              return (
                <div
                  key={item.key}
                  data-testid={`custom-glb-card-${item.key}`}
                  className="h-full rounded-xl glass-panel border border-white/12 p-2 sm:p-2.5 short-landscape:p-1.5 flex flex-col gap-1.5 sm:gap-2 min-w-0"
                >
                  <div className="relative aspect-[16/10] w-full rounded-lg bg-gradient-to-b from-black/45 to-black/25 border border-white/10 overflow-hidden flex items-center justify-center p-1.5">
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt={item.fileName}
                        className="w-full h-full object-contain drop-shadow-[0_6px_12px_rgba(0,0,0,0.45)]"
                      />
                    ) : (
                      <Box className="w-7 h-7 text-[#ff922e]/70" />
                    )}
                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/65 border border-white/12 text-[9px] font-mono-num uppercase tracking-wide text-[#ffb238]">
                      {item.slot}
                    </span>
                  </div>

                  <div className="mt-auto flex items-center justify-between gap-2 min-w-0 pt-0.5">
                    <div className="min-w-0 flex-1">
                      <div
                        title={item.fileName}
                        className="text-[11px] sm:text-xs font-semibold text-white truncate"
                      >
                        {item.fileName}
                      </div>
                      <div className="text-[9.5px] sm:text-[10px] font-mono-num text-slate-400 truncate">
                        {formatByteSize(item.byteLength)}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid={`btn-delete-glb-${item.key}`}
                      disabled={isDeleting}
                      onClick={() => handleDelete(item.key)}
                      aria-label={`Delete ${item.fileName}`}
                      title={`Delete ${item.fileName}`}
                      className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg glass-btn-subtle text-slate-300 hover:text-[#ff6b4a] hover:border-[#ff4d2e]/40 flex items-center justify-center shrink-0 transition-all cursor-pointer active:scale-95 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

const ROLE_LABELS: Record<string, string> = {
  administrator: 'Administrator',
  track_creator: 'Track Creator',
  lobby_host: 'Lobby Host',
  racer: 'Verified Racer',
  guest: 'Guest Driver',
};

interface ProfileSettingsSectionProps {
  playerName: string;
  onChangePlayerName?: (name: string) => void;
  onCloseSettings: () => void;
}

export const ProfileSettingsSection: React.FC<ProfileSettingsSectionProps> = ({
  playerName,
  onChangePlayerName,
  onCloseSettings,
}) => {
  const {
    user,
    role,
    isAuthenticated,
    openAuthView,
    updateProfile,
    logout,
    deleteAccount,
  } = useAuth();

  const [nameInput, setNameInput] = useState(user?.name || playerName);
  const [savingName, setSavingName] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [showDeletePanel, setShowDeletePanel] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [showDeletePassword, setShowDeletePassword] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setNameInput(user?.name || playerName);
  }, [user?.name, playerName]);

  if (!isAuthenticated || !user) {
    return (
      <div
        data-testid="profile-guest-section"
        className="h-full min-h-0 rounded-xl glass-panel border border-white/12 p-4 sm:p-6 flex flex-col items-center justify-center text-center gap-3"
      >
        <div className="w-12 h-12 rounded-2xl bg-[#ff5a00]/15 border border-[#ff5a00]/35 flex items-center justify-center text-[#ffb238]">
          <User className="w-6 h-6" />
        </div>
        <div className="space-y-1 max-w-sm">
          <h3 className="font-display text-sm sm:text-base font-bold text-white">
            Playing as Guest Driver
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            Sign in or create an account to save your driver profile, garage setup, studio drafts, and published tracks in the database.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button
            type="button"
            data-testid="btn-profile-signin"
            onClick={() => {
              onCloseSettings();
              openAuthView('login');
            }}
            className="min-h-[40px] px-4 rounded-xl glass-btn-primary text-[#141414] font-display font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign In</span>
          </button>
          <button
            type="button"
            data-testid="btn-profile-signup"
            onClick={() => {
              onCloseSettings();
              openAuthView('register');
            }}
            className="min-h-[40px] px-4 rounded-xl glass-btn-dark text-white font-semibold text-xs cursor-pointer"
          >
            Create Account
          </button>
        </div>
      </div>
    );
  }

  const initials =
    user.name
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p.charAt(0).toUpperCase())
      .join('') || 'TD';

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim().slice(0, 24);
    if (trimmed.length < 2) {
      setSaveError('Driver callsign must be at least 2 characters.');
      setSaveNotice(null);
      return;
    }
    setSavingName(true);
    setSaveError(null);
    setSaveNotice(null);
    const res = await updateProfile({ name: trimmed });
    setSavingName(false);
    if (!res.ok) {
      setSaveError(res.error || 'Could not update driver callsign.');
      return;
    }
    onChangePlayerName?.(trimmed);
    setSaveNotice('Driver profile saved to database.');
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    setSaveError(null);
    const res = await logout();
    setLoggingOut(false);
    if (!res.ok) {
      setSaveError(res.error || 'Sign-out failed. Please try again.');
      return;
    }
    setConfirmLogout(false);
    onCloseSettings();
  };

  const requiresPasswordForDelete = user.provider !== 'google';
  const canSubmitDelete =
    deleteConfirmText.trim() === 'DELETE' &&
    (!requiresPasswordForDelete || deletePassword.length > 0) &&
    !deletingAccount;

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitDelete) return;
    setDeletingAccount(true);
    setDeleteError(null);
    const res = await deleteAccount({
      confirmation: deleteConfirmText.trim(),
      ...(requiresPasswordForDelete ? { password: deletePassword } : {}),
    });
    setDeletingAccount(false);
    if (!res.ok) {
      setDeleteError(res.error || 'Account deletion failed.');
      return;
    }
    setShowDeletePanel(false);
    setDeleteConfirmText('');
    setDeletePassword('');
    onCloseSettings();
  };

  return (
    <div
      data-testid="profile-authenticated-section"
      className="h-full min-h-0 overflow-y-auto thin-scrollbar space-y-3 pr-0.5"
    >
      {/* Account Summary Card */}
      <div className="rounded-xl glass-panel border border-white/12 p-3 sm:p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {user.avatarUrl ? (
            <img
              src={user.avatarUrl}
              alt={user.name}
              referrerPolicy="no-referrer"
              className="w-11 h-11 rounded-xl object-cover border border-white/15 shrink-0"
            />
          ) : (
            <div className="w-11 h-11 rounded-xl bg-[#ff5a00]/25 border border-[#ff5a00]/45 flex items-center justify-center font-display text-sm font-bold text-[#ffd4b0] shrink-0">
              {initials}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-bold text-white truncate">{user.name}</span>
              {role === 'administrator' && <Shield className="w-3.5 h-3.5 text-[#ffb238] shrink-0" />}
            </div>
            <div className="text-xs text-slate-400 truncate">{user.email}</div>
            <div className="flex items-center gap-2 mt-0.5 text-[10.5px]">
              <span className="text-[#ff922e] font-semibold">
                {ROLE_LABELS[role] || 'Verified Racer'}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-400 capitalize">
                {user.provider === 'google' ? 'Google Account' : 'Email Account'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {saveError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-xs text-red-200">
          {saveError}
        </div>
      )}
      {saveNotice && (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 py-2 text-xs text-emerald-200">
          {saveNotice}
        </div>
      )}

      {/* Driver Callsign Form */}
      <form
        onSubmit={(e) => void handleSaveName(e)}
        className="rounded-xl glass-panel border border-white/12 p-3 sm:p-3.5 space-y-2"
      >
        <label htmlFor="profile-callsign" className="block text-xs font-semibold text-slate-200">
          Driver Callsign
        </label>
        <div className="flex items-center gap-2">
          <input
            id="profile-callsign"
            type="text"
            maxLength={24}
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder="Apex Driver"
            className="flex-1 min-w-0 min-h-[38px] rounded-lg bg-[#090d14] border border-white/15 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#ff5a00]"
          />
          <button
            type="submit"
            data-testid="btn-save-profile"
            disabled={savingName}
            className="min-h-[38px] px-3.5 rounded-lg glass-btn-orange-soft text-xs font-semibold text-[#ffe8d6] cursor-pointer disabled:opacity-50 shrink-0"
          >
            {savingName ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>

      {/* Account Actions: Change Password + Logout */}
      <div className="rounded-xl glass-panel border border-white/12 p-3 sm:p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-testid="btn-profile-change-password"
            onClick={() => {
              onCloseSettings();
              openAuthView('reset-password');
            }}
            className="min-h-[38px] px-3.5 rounded-lg glass-btn-dark text-xs font-semibold text-slate-100 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-[#079FE0]" />
            <span>Change Password</span>
          </button>

          {!confirmLogout && (
            <button
              type="button"
              data-testid="btn-settings-logout"
              onClick={() => setConfirmLogout(true)}
              className="min-h-[38px] px-3.5 rounded-lg border border-red-500/35 bg-red-500/12 hover:bg-red-500/22 text-xs font-semibold text-red-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          )}
        </div>

        {confirmLogout && (
          <div
            data-testid="settings-logout-confirm"
            className="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-2"
          >
            <span className="text-xs text-slate-300">
              Sign out and clear this device&apos;s session cookies?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="btn-cancel-logout"
                disabled={loggingOut}
                onClick={() => setConfirmLogout(false)}
                className="min-h-[34px] px-3 rounded-lg glass-btn-subtle text-xs font-semibold text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="btn-confirm-logout"
                disabled={loggingOut}
                onClick={() => void handleLogout()}
                className="min-h-[34px] px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white font-display font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
              >
                {loggingOut ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogOut className="w-3.5 h-3.5" />}
                <span>{loggingOut ? 'Signing out...' : 'Confirm Sign Out'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Danger Zone: Permanent Account Deletion */}
      <div className="rounded-xl border border-red-500/30 bg-red-950/20 p-3 sm:p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-red-200">
              <Trash2 className="w-3.5 h-3.5 text-red-400 shrink-0" />
              <span>Danger Zone — Delete Account</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-snug">
              Permanently deletes your driver profile, cloud and local studio drafts, and all published community tracks.
            </p>
          </div>
          {!showDeletePanel && (
            <button
              type="button"
              data-testid="btn-open-delete-account"
              onClick={() => {
                setShowDeletePanel(true);
                setDeleteError(null);
              }}
              className="min-h-[36px] px-3 rounded-lg border border-red-500/40 bg-red-500/15 hover:bg-red-500/25 text-xs font-semibold text-red-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete Account</span>
            </button>
          )}
        </div>

        {showDeletePanel && (
          <form
            data-testid="delete-account-panel"
            onSubmit={(e) => void handleDeleteAccount(e)}
            className="pt-2.5 border-t border-red-500/20 space-y-2.5"
          >
            {deleteError && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/45 bg-red-500/15 px-3 py-2 text-xs text-red-200 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 short-landscape:grid-cols-2 gap-2.5">
              <div className={requiresPasswordForDelete ? '' : 'sm:col-span-2 short-landscape:col-span-2'}>
                <label
                  htmlFor="delete-account-confirm"
                  className="block text-[11px] font-semibold text-red-100 mb-1"
                >
                  Type <span className="font-mono-num text-red-300">DELETE</span> to confirm
                </label>
                <input
                  id="delete-account-confirm"
                  data-testid="input-delete-confirm"
                  type="text"
                  autoComplete="off"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="DELETE"
                  className="w-full min-h-[38px] rounded-lg bg-[#090d14] border border-red-500/35 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-red-400"
                />
              </div>

              {requiresPasswordForDelete && (
                <div>
                  <label
                    htmlFor="delete-account-password"
                    className="block text-[11px] font-semibold text-red-100 mb-1"
                  >
                    Current Password
                  </label>
                  <div className="relative">
                    <input
                      id="delete-account-password"
                      data-testid="input-delete-password"
                      type={showDeletePassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full min-h-[38px] rounded-lg bg-[#090d14] border border-red-500/35 pl-3 pr-9 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-red-400"
                    />
                    <button
                      type="button"
                      aria-label={showDeletePassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowDeletePassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
                    >
                      {showDeletePassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                data-testid="btn-cancel-delete-account"
                disabled={deletingAccount}
                onClick={() => {
                  setShowDeletePanel(false);
                  setDeleteConfirmText('');
                  setDeletePassword('');
                  setDeleteError(null);
                }}
                className="min-h-[36px] px-3.5 rounded-lg glass-btn-subtle text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="btn-confirm-delete-account"
                disabled={!canSubmitDelete}
                className="min-h-[36px] px-3.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-display font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              >
                {deletingAccount ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{deletingAccount ? 'Deleting...' : 'Delete Permanently'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

interface CustomTracksSectionProps {
  isAuthenticated?: boolean;
  onOpenLogin?: () => void;
  onModifyPublishedTrack: (track: TrackDefinition) => void;
  onDeletePublishedTrack: (trackId: string) => void;
}

export const CustomTracksSection: React.FC<CustomTracksSectionProps> = ({
  isAuthenticated = false,
  onOpenLogin,
  onModifyPublishedTrack,
  onDeletePublishedTrack,
}) => {
  const { role } = useAuth();
  const isAdminUser = isAuthenticated && role === 'administrator';
  const [publishedTracks, setPublishedTracks] = useState<TrackDefinition[]>([]);
  const [cloudDrafts, setCloudDrafts] = useState<SavedProject[]>([]);
  const [localDrafts, setLocalDrafts] = useState<SavedProject[]>(() => loadLocalStudioDrafts());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyTrackId, setBusyTrackId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setLocalDrafts(loadLocalStudioDrafts());
    try {
      if (!isAuthenticated) {
        setPublishedTracks([]);
        setCloudDrafts([]);
        return;
      }

      const [tracksRes, draftsRes] = await Promise.all([
        fetch('/api/tracks?scope=mine', { credentials: 'same-origin' }),
        fetch('/api/drafts', { credentials: 'same-origin' }),
      ]);

      if (tracksRes.ok) {
        const data = (await tracksRes.json()) as { tracks?: TrackDefinition[] };
        setPublishedTracks(Array.isArray(data.tracks) ? data.tracks : []);
      } else if (tracksRes.status === 401) {
        setPublishedTracks([]);
      } else {
        setError('Could not load your published tracks.');
      }

      if (draftsRes.ok) {
        const dData = (await draftsRes.json()) as { drafts?: SavedProject[] };
        setCloudDrafts(Array.isArray(dData.drafts) ? dData.drafts : []);
      }
    } catch {
      setError('Could not reach community track server.');
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCopyMapCode = (track: TrackDefinition) => {
    if (!track.mapCode) return;
    navigator.clipboard?.writeText(track.mapCode).catch(() => {});
    setCopiedId(track.id);
    window.setTimeout(() => setCopiedId((curr) => (curr === track.id ? null : curr)), 1500);
  };

  const handleModify = async (trackId: string) => {
    setBusyTrackId(trackId);
    setError(null);
    try {
      const res = await fetch(`/api/tracks/${encodeURIComponent(trackId)}`, { credentials: 'same-origin' });
      const data = (await res.json()) as { track?: TrackDefinition; error?: string };
      if (!res.ok || !data.track) {
        throw new Error(data.error || 'Could not load track for editing.');
      }
      onModifyPublishedTrack(data.track);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open track in Track Studio.');
    } finally {
      setBusyTrackId(null);
    }
  };

  const handleDeletePublished = async (trackId: string) => {
    setBusyTrackId(trackId);
    setError(null);
    try {
      const res = await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}`, {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not delete track.');
      }
      unlinkPublishedTrackFromDrafts(trackId);
      setPublishedTracks((prev) => prev.filter((t) => t.id !== trackId));
      setLocalDrafts(loadLocalStudioDrafts());
      onDeletePublishedTrack(trackId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyTrackId(null);
    }
  };

  const handleDeleteDraft = async (projectId: string, isCloud: boolean) => {
    if (isCloud) {
      await apiFetch(`/api/drafts/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
      setCloudDrafts((prev) => prev.filter((d) => d.id !== projectId));
    }
    const updated = deleteLocalStudioDraft(projectId);
    setLocalDrafts(updated);
  };

  const mergedDrafts = [
    ...cloudDrafts.map((d) => ({ draft: d, isCloud: true })),
    ...localDrafts
      .filter((ld) => !cloudDrafts.some((cd) => cd.id === ld.id))
      .map((d) => ({ draft: d, isCloud: false })),
  ];

  return (
    <div
      data-testid="custom-tracks-section"
      className="h-full min-h-0 flex flex-col gap-2.5 overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <MapIcon className="w-3.5 h-3.5 text-[#ff922e] shrink-0" />
          <span className="text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-slate-200 truncate">
            {isAdminUser ? 'All Community Tracks' : 'Your Published Tracks'}
          </span>
        </div>
      </div>

      {error && (
        <div className="px-2.5 py-1.5 rounded-lg bg-red-500/15 border border-red-500/35 text-[11px] text-red-200 shrink-0">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar space-y-3 pr-0.5">
        {/* Global Published Tracks List */}
        <div className="space-y-1.5">
          {loading ? (
            <div className="rounded-xl glass-panel border border-white/12 py-6 text-center text-xs text-slate-400">
              Loading your global custom tracks...
            </div>
          ) : !isAuthenticated ? (
            <div
              data-testid="custom-tracks-signin-prompt"
              className="rounded-xl glass-panel border border-white/12 py-5 px-4 text-center space-y-2.5"
            >
              <p className="text-xs font-semibold text-white">
                Sign in to publish and manage global community tracks
              </p>
              <p className="text-[10.5px] text-slate-400 max-w-sm mx-auto">
                Guest drivers can race all community tracks and save drafts locally. Sign in to publish circuits under your account.
              </p>
              {onOpenLogin && (
                <button
                  type="button"
                  data-testid="btn-custom-tracks-signin"
                  onClick={onOpenLogin}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg glass-btn-primary text-[#141414] font-display font-bold text-xs cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign In / Register</span>
                </button>
              )}
            </div>
          ) : publishedTracks.length === 0 ? (
            <div
              data-testid="custom-tracks-empty"
              className="rounded-xl glass-panel border border-white/12 py-5 px-4 text-center space-y-1"
            >
              <p className="text-xs font-semibold text-white">No published tracks from this creator yet</p>
              <p className="text-[10.5px] text-slate-400">
                Design a circuit in Track Studio and publish globally to get a permanent Map Code.
              </p>
            </div>
          ) : (
            publishedTracks.map((trk) => {
              const busy = busyTrackId === trk.id;
              return (
                <div
                  key={trk.id}
                  data-testid={`custom-track-row-${trk.id}`}
                  className="rounded-xl glass-panel border border-white/12 px-2.5 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-semibold text-white truncate">
                        {trk.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-orange-500/15 border border-orange-500/35 font-mono-num text-[9.5px] font-bold text-orange-300 shrink-0">
                        {trk.mapCode} · v{trk.version ?? 1}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono-num text-slate-400 truncate mt-0.5">
                      By {trk.author} · {trk.roadWidth}m road · {trk.propCount ?? trk.placedProps?.length ?? 0} props
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopyMapCode(trk)}
                      title="Copy Map Code"
                      aria-label={`Copy ${trk.mapCode}`}
                      className="h-7 px-2 rounded-lg glass-btn-subtle text-[10.5px] font-mono-num text-slate-200 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedId === trk.id ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3 text-slate-300" />
                      )}
                      <span className="hidden sm:inline">{copiedId === trk.id ? 'Copied' : 'Code'}</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`btn-modify-track-${trk.id}`}
                      disabled={busy}
                      onClick={() => void handleModify(trk.id)}
                      className="h-7 px-2 rounded-lg glass-btn-orange-soft text-[10.5px] font-semibold text-[#ffe8d6] inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                      title="Modify in Track Studio & Republish In-Place"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Modify</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`btn-delete-track-${trk.id}`}
                      disabled={busy}
                      onClick={() => void handleDeletePublished(trk.id)}
                      aria-label={`Delete ${trk.name}`}
                      title="Delete permanently from global catalog"
                      className="w-7 h-7 rounded-lg glass-btn-subtle text-slate-300 hover:text-[#ff6b4a] hover:border-[#ff4d2e]/40 flex items-center justify-center cursor-pointer disabled:opacity-45"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Studio Drafts (Database Cloud Drafts + Device Drafts) */}
        {mergedDrafts.length > 0 && (
          <div className="space-y-1.5 pt-1 border-t border-white/10">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
              Studio Drafts ({mergedDrafts.length})
            </div>
            {mergedDrafts.map(({ draft, isCloud }) => (
              <div
                key={draft.id}
                data-testid={`local-draft-row-${draft.id}`}
                className="rounded-xl glass-panel border border-white/10 px-2.5 py-1.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-100 truncate">{draft.name}</div>
                  <div className="text-[10px] font-mono-num text-slate-400 truncate">
                    {draft.props.length} props · {isCloud ? 'Synced to database' : 'Saved on device'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteDraft(draft.id, isCloud)}
                  aria-label={`Delete draft ${draft.name}`}
                  className="w-7 h-7 rounded-lg glass-btn-subtle text-slate-300 hover:text-[#ff6b4a] flex items-center justify-center cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export type TitleSettingsSectionId = 'profile' | 'graphics' | 'music' | 'custom-glb' | 'custom-tracks';

interface TitleSettingsModalProps {
  initialSection?: TitleSettingsSectionId;
  isAuthenticated?: boolean;
  onOpenLogin?: () => void;
  playerName?: string;
  onChangePlayerName?: (name: string) => void;
  graphicsQuality: GraphicsQuality;
  onChangeGraphicsQuality: (quality: GraphicsQuality) => void;
  volume?: number;
  audioMix: AudioMixSettings;
  muted: boolean;
  onChangeVolume?: (volume: number) => void;
  onChangeChannelVolume: (channel: AudioChannelId, volume: number) => void;
  onToggleMute: () => void;
  perfTelemetry: PerformanceTelemetrySnapshot;
  onModifyPublishedTrack: (track: TrackDefinition) => void;
  onDeletePublishedTrack: (trackId: string) => void;
  onClose: () => void;
}

export const TitleSettingsModal: React.FC<TitleSettingsModalProps> = ({
  initialSection = 'graphics',
  isAuthenticated = false,
  onOpenLogin,
  playerName = 'Apex Driver',
  onChangePlayerName,
  graphicsQuality,
  onChangeGraphicsQuality,
  audioMix,
  muted,
  onChangeChannelVolume,
  onToggleMute,
  perfTelemetry,
  onModifyPublishedTrack,
  onDeletePublishedTrack,
  onClose,
}) => {
  const [section, setSection] = useState<TitleSettingsSectionId>(initialSection);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const sectionTitle =
    section === 'profile'
      ? 'Profile'
      : section === 'graphics'
        ? 'Graphics'
        : section === 'music'
          ? 'Music'
          : section === 'custom-glb'
            ? 'Custom GLB Models'
            : 'Custom Tracks';

  return (
    <div
      data-testid="title-settings-modal"
      className="fixed inset-0 z-40 glass-fullscreen overflow-hidden flex items-center justify-center px-[max(0.75rem,calc(var(--safe-left)+0.5rem))] pr-[max(0.75rem,calc(var(--safe-right)+0.5rem))] pt-[max(0.75rem,calc(var(--safe-top)+0.4rem))] pb-[max(0.75rem,calc(var(--safe-bottom)+0.4rem))] sm:p-6 short-landscape:py-2"
    >
      <div className="w-full max-w-4xl h-full md:h-[500px] md:max-h-[calc(100dvh-3rem)] short-landscape:h-full short-landscape:max-h-full rounded-2xl glass-panel border border-white/12 p-2.5 sm:p-4 short-landscape:p-2.5 flex flex-row items-stretch gap-2.5 sm:gap-4 short-landscape:gap-3 overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.45)]">
        {/* Vertical Section Sidebar */}
        <nav
          className="w-[108px] min-[480px]:w-[128px] sm:w-[164px] shrink-0 flex flex-col gap-1.5 sm:gap-2 pr-2 sm:pr-3.5 border-r border-white/12"
          role="tablist"
          aria-orientation="vertical"
          aria-label="Home settings sections"
        >
          <button
            type="button"
            role="tab"
            aria-selected={section === 'profile'}
            data-testid="tab-title-profile"
            onClick={() => setSection('profile')}
            className={`w-full text-left px-2 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 sm:gap-2 ${
              section === 'profile'
                ? 'glass-btn-orange-soft text-[#ffe8d6]'
                : 'glass-btn-subtle text-slate-300 hover:text-white'
            }`}
          >
            <User className="w-3.5 h-3.5 shrink-0 text-[#ff922e]" />
            <span className="truncate">Profile</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'graphics'}
            data-testid="tab-title-graphics"
            onClick={() => setSection('graphics')}
            className={`w-full text-left px-2 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 sm:gap-2 ${
              section === 'graphics'
                ? 'glass-btn-orange-soft text-[#ffe8d6]'
                : 'glass-btn-subtle text-slate-300 hover:text-white'
            }`}
          >
            <Monitor className="w-3.5 h-3.5 shrink-0 text-[#ff922e]" />
            <span className="truncate">Graphics</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'music'}
            data-testid="tab-title-music"
            onClick={() => setSection('music')}
            className={`w-full text-left px-2.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 sm:gap-2 ${
              section === 'music'
                ? 'glass-btn-orange-soft text-[#ffe8d6]'
                : 'glass-btn-subtle text-slate-300 hover:text-white'
            }`}
          >
            <Music className="w-3.5 h-3.5 shrink-0 text-[#ff922e]" />
            <span className="truncate">Music</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'custom-glb'}
            data-testid="tab-title-custom-glb"
            onClick={() => setSection('custom-glb')}
            className={`w-full text-left px-2.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 sm:gap-2 ${
              section === 'custom-glb'
                ? 'glass-btn-orange-soft text-[#ffe8d6]'
                : 'glass-btn-subtle text-slate-300 hover:text-white'
            }`}
          >
            <Box className="w-3.5 h-3.5 shrink-0 text-[#ff922e]" />
            <span className="leading-tight">Custom GLB Models</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'custom-tracks'}
            data-testid="tab-title-custom-tracks"
            onClick={() => setSection('custom-tracks')}
            className={`w-full text-left px-2.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 sm:gap-2 ${
              section === 'custom-tracks'
                ? 'glass-btn-orange-soft text-[#ffe8d6]'
                : 'glass-btn-subtle text-slate-300 hover:text-white'
            }`}
          >
            <MapIcon className="w-3.5 h-3.5 shrink-0 text-[#ff922e]" />
            <span className="leading-tight">Custom Tracks</span>
          </button>
        </nav>

        {/* Right Column: Aligned Section Bar + Close Button + Active Section Content */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2 short-landscape:gap-1.5 overflow-hidden">
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/10 shrink-0 min-h-[34px]">
            <span className="font-display text-xs sm:text-sm font-bold tracking-wider uppercase text-slate-200 truncate">
              {sectionTitle}
            </span>
            <button
              type="button"
              data-testid="btn-close-title-settings"
              aria-label="Close settings"
              onClick={onClose}
              className="w-7 h-7 sm:w-8 sm:h-8 flex items-center justify-center rounded-lg glass-btn-subtle text-slate-200 hover:text-white transition-all cursor-pointer active:scale-95 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            {section === 'profile' ? (
              <ProfileSettingsSection
                playerName={playerName}
                onChangePlayerName={onChangePlayerName}
                onCloseSettings={onClose}
              />
            ) : section === 'graphics' ? (
              <GraphicsSettingsSection
                graphicsQuality={graphicsQuality}
                onChangeGraphicsQuality={onChangeGraphicsQuality}
                perfTelemetry={perfTelemetry}
              />
            ) : section === 'music' ? (
              <MusicSettingsSection
                audioMix={audioMix}
                muted={muted}
                onChangeChannelVolume={onChangeChannelVolume}
                onToggleMute={onToggleMute}
              />
            ) : section === 'custom-glb' ? (
              <CustomGlbModelsSection />
            ) : (
              <CustomTracksSection
                isAuthenticated={isAuthenticated}
                onOpenLogin={onOpenLogin}
                onModifyPublishedTrack={onModifyPublishedTrack}
                onDeletePublishedTrack={onDeletePublishedTrack}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

