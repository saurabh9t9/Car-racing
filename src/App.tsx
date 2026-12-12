import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { LoadingScreen } from './components/LoadingScreen';
import { NotFoundPage } from './components/NotFoundPage';
import { RaceHud, type VirtualControlKey } from './components/RaceHud';
import type { TitleSettingsSectionId } from './components/SettingsModal';
import { TitleOverlay } from './components/TitleOverlay';
import { useAuth } from './context/AuthContext';
import { apiFetch } from './lib/authApi';
import { isNotFoundAppPath } from './shared/routes';

function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (firstErr) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      try {
        return await factory();
      } catch {
        throw firstErr;
      }
    }
  });
}

const LoginView = lazyWithRetry(() =>
  import('./components/auth/LoginView').then((m) => ({ default: m.LoginView })),
);
const PasswordResetView = lazyWithRetry(() =>
  import('./components/auth/PasswordResetView').then((m) => ({ default: m.PasswordResetView })),
);
const RegisterView = lazyWithRetry(() =>
  import('./components/auth/RegisterView').then((m) => ({ default: m.RegisterView })),
);
const GarageModal = lazyWithRetry(() =>
  import('./components/GarageModal').then((m) => ({ default: m.GarageModal })),
);
const LobbyModal = lazyWithRetry(() =>
  import('./components/LobbyModal').then((m) => ({ default: m.LobbyModal })),
);
const MapSelectModal = lazyWithRetry(() =>
  import('./components/MapSelectModal').then((m) => ({ default: m.MapSelectModal })),
);
const PauseModal = lazyWithRetry(() =>
  import('./components/PauseResultsModal').then((m) => ({ default: m.PauseModal })),
);
const ResultsModal = lazyWithRetry(() =>
  import('./components/PauseResultsModal').then((m) => ({ default: m.ResultsModal })),
);
const TitleSettingsModal = lazyWithRetry(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.TitleSettingsModal })),
);
const TrackBuilderStudio = lazyWithRetry(() =>
  import('./trackBuilder/TrackBuilderStudio').then((m) => ({ default: m.TrackBuilderStudio })),
);
import { soundEngine } from './game/audio';
import type { StartupLoadProgress } from './game/customModels';
import { RaceEngine, type HudTelemetry } from './game/RaceEngine';
import type { AudioChannelId, AudioMixSettings } from './shared/audioSettings';
import {
  loadHudSettings,
  saveHudSettings,
  type HudSettings,
} from './shared/hudSettings';
import { loadGraphicsQuality, type GraphicsQuality } from './shared/graphicsQuality';
import {
  INITIAL_PERF_TELEMETRY,
  type PerformanceTelemetrySnapshot,
} from './shared/perfTelemetry';
import { DEFAULT_CAR_CONFIG } from './shared/physics';
import { OPEN_WORLD_TRACK_ID } from './shared/openWorld';
import { STARTER_TRACKS } from './shared/trackMath';
import type {
  ClientMessage,
  RaceInput,
  RoomSnapshot,
  ServerMessage,
  TrackDefinition,
  TrackTheme,
  VehicleConfig,
  WeatherPreset,
} from './shared/types';
import {
  getDefaultWeatherForTheme,
  isWeatherPreset,
  normalizeWeatherPreset,
} from './shared/weather';

type ActiveScreen = 'loading' | 'title' | 'map' | 'garage' | 'studio' | 'lobby' | 'playing' | 'paused' | 'gameover';

const CAR_STORAGE_KEY = 'slipstream_ram_car_v2';
const NAME_STORAGE_KEY = 'slipstream_ram_name_v1';

function loadSavedCar(): VehicleConfig {
  try {
    const raw = localStorage.getItem(CAR_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.chassis && parsed.stats) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_CAR_CONFIG;
}

function loadSavedName(): string {
  try {
    return localStorage.getItem(NAME_STORAGE_KEY) || 'Apex Driver';
  } catch {
    return 'Apex Driver';
  }
}

const INITIAL_HUD: HudTelemetry = {
  speedKmh: 0,
  position: 1,
  totalRacers: 6,
  lap: 1,
  totalLaps: 3,
  elapsedMs: 0,
  bestLapMs: null,
  dashCooldownRatio: 0,
  dashDir: 0,
  ramHits: 0,
  countdownSec: 3,
  status: 'countdown',
  racersMinimap: [],
  standings: [],
  recentRamBanner: null,
  gear: 1,
  rpm: 1200,
  redlineRpm: 8000,
  nitro: 1,
  nitroActive: false,
  nitroTimer: 0,
  nitroCooldown: 0,
  surface: 'asphalt',
  driftFactor: 0,
  driftMode: false,
  cameraMode: 'chase',
  recoveryCooldown: 0,
};

export default function App() {
  const {
    user,
    loading: authLoading,
    isAuthenticated,
    activeAuthView,
    openAuthView,
    handleSessionExpired,
    updateProfile,
  } = useAuth();
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<RaceEngine | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [screen, setScreen] = useState<ActiveScreen>('loading');
  const [resourcesReady, setResourcesReady] = useState(false);
  const hasAutoOpenedAuthRef = useRef(false);
  const hasSyncedCarRef = useRef<string | null>(null);
  const [loadProgress, setLoadProgress] = useState<StartupLoadProgress>({
    percent: 0,
  });
  const [tracks, setTracks] = useState<TrackDefinition[]>(STARTER_TRACKS);
  const [selectedTrackId, setSelectedTrackId] = useState<string>(STARTER_TRACKS[0].id);
  const [weather, setWeather] = useState<WeatherPreset>(() =>
    getDefaultWeatherForTheme(STARTER_TRACKS[0].theme),
  );
  const [playerName, setPlayerName] = useState<string>(loadSavedName);
  const [car, setCar] = useState<VehicleConfig>(loadSavedCar);
  const [carThumbnails, setCarThumbnails] = useState<Record<string, string>>({});
  const [modelLoading, setModelLoading] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(() => soundEngine.getVolume());
  const [audioMix, setAudioMix] = useState<AudioMixSettings>(() => soundEngine.getMix());
  const [muted, setMuted] = useState<boolean>(() => soundEngine.isMuted());
  const [hud, setHud] = useState<HudTelemetry>(INITIAL_HUD);
  const [perfTelemetry, setPerfTelemetry] = useState<PerformanceTelemetrySnapshot>(
    INITIAL_PERF_TELEMETRY,
  );
  const [hudSettings, setHudSettings] = useState<HudSettings>(loadHudSettings);
  const [graphicsQuality, setGraphicsQuality] = useState<GraphicsQuality>(loadGraphicsQuality);
  const [hudSettingsOpen, setHudSettingsOpen] = useState<boolean>(false);
  const [titleSettingsOpen, setTitleSettingsOpen] = useState<boolean>(false);
  const [titleSettingsSection, setTitleSettingsSection] = useState<TitleSettingsSectionId>('profile');
  const [editingStudioTrack, setEditingStudioTrack] = useState<TrackDefinition | null>(null);
  const [webglContextLost, setWebglContextLost] = useState<boolean>(false);
  const [notFoundPath, setNotFoundPath] = useState<string | null>(() =>
    typeof window !== 'undefined' && isNotFoundAppPath(window.location.pathname)
      ? window.location.pathname
      : null,
  );
  const [notFoundReason, setNotFoundReason] = useState<string | null>(null);
  const [tracksLoaded, setTracksLoaded] = useState<boolean>(false);

  // Multiplayer WebSocket state
  const [wsConnected, setWsConnected] = useState(false);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [lobbyError, setLobbyError] = useState<string | null>(null);
  const [isOnlineRace, setIsOnlineRace] = useState(false);
  const [isOpenWorldActive, setIsOpenWorldActive] = useState(false);

  // Refs for stable access inside WebSocket & keyboard callbacks
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const selectedTrackIdRef = useRef(selectedTrackId);
  selectedTrackIdRef.current = selectedTrackId;
  const weatherRef = useRef(weather);
  weatherRef.current = weather;
  const weatherLockedRef = useRef(false);
  const carRef = useRef(car);
  carRef.current = car;
  const playerNameRef = useRef(playerName);
  playerNameRef.current = playerName;
  const roomRef = useRef(room);
  const playerIdRef = useRef(playerId);
  playerIdRef.current = playerId;
  const titleSettingsOpenRef = useRef(titleSettingsOpen);
  titleSettingsOpenRef.current = titleSettingsOpen;
  const hudSettingsOpenRef = useRef(hudSettingsOpen);
  hudSettingsOpenRef.current = hudSettingsOpen;
  const activeAuthViewRef = useRef(activeAuthView);
  activeAuthViewRef.current = activeAuthView;
  const handleSessionExpiredRef = useRef(handleSessionExpired);
  handleSessionExpiredRef.current = handleSessionExpired;

  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) ?? tracks[0];

  const notFoundRoute = Boolean(notFoundPath || notFoundReason);

  // Sync 404 route state with browser history back/forward
  useEffect(() => {
    const syncRoute = () => {
      setNotFoundPath(
        isNotFoundAppPath(window.location.pathname) ? window.location.pathname : null,
      );
      setNotFoundReason(null);
    };
    window.addEventListener('popstate', syncRoute);
    return () => window.removeEventListener('popstate', syncRoute);
  }, []);

  // Mirror game state & active weather to document.body.dataset
  useEffect(() => {
    if (notFoundRoute) document.body.dataset.state = 'notfound';
    else if (screen === 'loading') document.body.dataset.state = 'loading';
    else if (screen === 'playing') document.body.dataset.state = 'playing';
    else if (screen === 'paused') document.body.dataset.state = 'paused';
    else if (screen === 'gameover') document.body.dataset.state = 'gameover';
    else document.body.dataset.state = 'title';
  }, [screen, notFoundRoute]);

  useEffect(() => {
    document.body.dataset.weather = weather;
  }, [weather]);

  useEffect(() => {
    engineRef.current?.setSuspended(screen === 'studio' || notFoundRoute);
  }, [screen, notFoundRoute]);

  // Play main background music from initial load until a match starts
  useEffect(() => {
    const autostartParam =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('autostart') === '1';
    const isPreMatch =
      !notFoundRoute &&
      (screen === 'loading' ||
        screen === 'title' ||
        screen === 'map' ||
        screen === 'garage' ||
        screen === 'studio' ||
        screen === 'lobby');
    const shouldPlayMenuMusic = isPreMatch && !(screen === 'loading' && autostartParam);
    soundEngine.setMenuMusicActive(shouldPlayMenuMusic);
  }, [screen, notFoundRoute]);

  // Persist car & callsign
  useEffect(() => {
    try {
      localStorage.setItem(CAR_STORAGE_KEY, JSON.stringify(car));
    } catch {
      // ignore
    }
  }, [car]);

  useEffect(() => {
    try {
      localStorage.setItem(NAME_STORAGE_KEY, playerName);
    } catch {
      // ignore
    }
  }, [playerName]);

  useEffect(() => {
    saveHudSettings(hudSettings);
  }, [hudSettings]);

  const sendWs = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const tracksFetchInFlightRef = useRef<Promise<void> | null>(null);
  const fetchTracks = useCallback(async () => {
    if (tracksFetchInFlightRef.current) {
      return tracksFetchInFlightRef.current;
    }
    const work = (async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId =
        typeof window !== 'undefined' && controller
          ? window.setTimeout(() => controller.abort(), 8000)
          : null;
      try {
        const res = await apiFetch('/api/tracks', {
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.tracks) && data.tracks.length > 0) {
          setTracks(data.tracks);
        }
      } catch {
        // fallback to starter tracks
      } finally {
        if (timeoutId !== null && typeof window !== 'undefined') {
          window.clearTimeout(timeoutId);
        }
        setTracksLoaded(true);
        tracksFetchInFlightRef.current = null;
      }
    })();
    tracksFetchInFlightRef.current = work;
    return work;
  }, []);

  // Adopt authenticated driver name & cloud vehicle config when user restores/logs in
  useEffect(() => {
    if (user?.name && (playerNameRef.current === 'Apex Driver' || playerNameRef.current.trim().length < 2)) {
      setPlayerName(user.name.slice(0, 20));
    }
  }, [user?.name]);

  useEffect(() => {
    if (!user?.id) {
      hasSyncedCarRef.current = null;
      return;
    }
    if (user.carConfig && hasSyncedCarRef.current !== user.id) {
      hasSyncedCarRef.current = user.id;
      setCar(user.carConfig);
      engineRef.current?.enterTitleMode(user.carConfig);
    }
  }, [user?.id, user?.carConfig]);

  // Automatically open Sign In / Sign Up right after startup resources finish downloading
  useEffect(() => {
    if (notFoundRoute || !resourcesReady || authLoading || hasAutoOpenedAuthRef.current) return;
    hasAutoOpenedAuthRef.current = true;
    if (!isAuthenticated && !activeAuthViewRef.current) {
      openAuthView('login', undefined, { preserveError: true });
    }
  }, [notFoundRoute, resourcesReady, authLoading, isAuthenticated, openAuthView]);

  // Resolve optional ?track= or ?map= deep links (triggering 404 if requested map does not exist)
  const handledDeepLinkRef = useRef(false);
  useEffect(() => {
    if (!tracksLoaded || notFoundPath || handledDeepLinkRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const reqTrackId = params.get('track')?.trim();
    const reqMapCode = params.get('map')?.trim().toUpperCase();
    if (!reqTrackId && !reqMapCode) return;

    handledDeepLinkRef.current = true;
    const matched = tracks.find(
      (t) =>
        (reqTrackId && t.id === reqTrackId) ||
        (reqMapCode && t.mapCode?.toUpperCase() === reqMapCode),
    );
    if (!matched) {
      setNotFoundReason(
        reqMapCode
          ? `Map code "${reqMapCode}" does not exist or has been removed.`
          : `Circuit "${reqTrackId}" was not found.`,
      );
      return;
    }
    setSelectedTrackId(matched.id);
    const nextWeather = getDefaultWeatherForTheme(matched.theme);
    setWeather(nextWeather);
    engineRef.current?.loadTrack(matched, nextWeather);
  }, [tracksLoaded, tracks, notFoundPath]);

  // Fetch community tracks on mount
  useEffect(() => {
    void fetchTracks();
  }, [fetchTracks]);

  // Reset tracks and active scene cleanly when user permanently deletes their account
  useEffect(() => {
    const onAccountDeleted = () => {
      setTitleSettingsOpen(false);
      setHudSettingsOpen(false);
      setEditingStudioTrack(null);
      setRoom(null);
      roomRef.current = null;
      setScreen('title');

      const currentTrack =
        tracks.find((t) => t.id === selectedTrackIdRef.current) ?? STARTER_TRACKS[0];
      if (!currentTrack?.isBuiltIn) {
        const fallback = STARTER_TRACKS[0];
        setSelectedTrackId(fallback.id);
        const nextWeather = weatherLockedRef.current
          ? weatherRef.current
          : getDefaultWeatherForTheme(fallback.theme);
        if (!weatherLockedRef.current) setWeather(nextWeather);
        engineRef.current?.loadTrack(fallback, nextWeather);
        engineRef.current?.enterTitleMode(carRef.current);
      } else {
        engineRef.current?.enterTitleMode(carRef.current);
      }
      void fetchTracks();
    };

    window.addEventListener('turbo-drifter:account-deleted', onAccountDeleted);
    return () => window.removeEventListener('turbo-drifter:account-deleted', onAccountDeleted);
  }, [fetchTracks, tracks]);

  // Connect WebSocket once on mount and rebind smoothly whenever authenticated user changes
  const authIdentityKey = user?.id ?? 'guest';
  useEffect(() => {
    let closedByUnmount = false;
    let reconnectTimer: number | null = null;
    let reconnectDelayMs = 1800;

    const connect = () => {
      if (closedByUnmount) return;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const existing = wsRef.current;
      if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
        return;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectDelayMs = 1800;
        setWsConnected(true);
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        setWsConnected(false);
        if (!closedByUnmount) {
          const delay = reconnectDelayMs;
          reconnectDelayMs = Math.min(reconnectDelayMs * 2, 30_000);
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };

      ws.onmessage = (event) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data) as ServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'welcome') {
          setPlayerId(msg.playerId);
        } else if (msg.type === 'auth:expired') {
          setLobbyError(msg.message);
          handleSessionExpiredRef.current(msg.message);
        } else if (msg.type === 'room:error') {
          setLobbyError(msg.message);
        } else if (msg.type === 'room:joined') {
          setLobbyError(null);
          setPlayerId(msg.playerId);
          setRoom(msg.room);
          roomRef.current = msg.room;
          // Refresh tracks in case host picked a newly published community track
          fetchTracks();
        } else if (msg.type === 'room:state') {
          const prevRoom = roomRef.current;
          roomRef.current = msg.room;
          const raceActive = screenRef.current === 'playing' || screenRef.current === 'paused';
          if (!raceActive || msg.room.status === 'finished') {
            setRoom(msg.room);
          }

          // If host changed track to one we don't have locally yet, refresh tracks
          if (
            msg.room.config.trackId !== OPEN_WORLD_TRACK_ID &&
            !tracksRef.current.some((t) => t.id === msg.room.config.trackId)
          ) {
            fetchTracks();
          }

          // Transition from waiting -> countdown/racing
          if (
            (msg.room.status === 'countdown' || msg.room.status === 'racing') &&
            (!prevRoom || prevRoom.status === 'waiting')
          ) {
            const roomIsOpenWorld =
              msg.room.config.mode === 'open_world' ||
              msg.room.config.trackId === OPEN_WORLD_TRACK_ID;
            const trackDef =
              msg.room.pinnedTrack ??
              tracksRef.current.find((t) => t.id === msg.room.config.trackId) ??
              STARTER_TRACKS[0];
            const roomWeather = normalizeWeatherPreset(msg.room.config.weather, trackDef.theme);
            if (!roomIsOpenWorld) {
              setSelectedTrackId(trackDef.id);
            }
            setWeather(roomWeather);
            setIsOnlineRace(true);
            setIsOpenWorldActive(roomIsOpenWorld);
            setScreen('playing');
            if (roomIsOpenWorld) {
              engineRef.current?.startOnlineOpenWorld(
                msg.room,
                playerIdRef.current ?? '',
                roomWeather,
              );
            } else {
              engineRef.current?.startOnlineRace(
                msg.room,
                playerIdRef.current ?? '',
                trackDef,
                roomWeather,
              );
            }
          } else if (
            (msg.room.status === 'countdown' || msg.room.status === 'racing') &&
            (screenRef.current === 'playing' || screenRef.current === 'paused')
          ) {
            if (
              msg.room.config.mode === 'open_world' &&
              msg.room.config.weather &&
              msg.room.config.weather !== weatherRef.current
            ) {
              setWeather(msg.room.config.weather);
            }
            engineRef.current?.applyOnlineSnapshot(msg.room);
          } else if (msg.room.status === 'finished') {
            engineRef.current?.applyOnlineSnapshot(msg.room);
            setScreen('gameover');
          } else if (
            msg.room.status === 'waiting' &&
            (screenRef.current === 'gameover' ||
              screenRef.current === 'playing' ||
              screenRef.current === 'paused')
          ) {
            setIsOnlineRace(false);
            setIsOpenWorldActive(false);
            setScreen('lobby');
            engineRef.current?.loadTrack(
              tracksRef.current.find((t) => t.id === selectedTrackIdRef.current) ?? STARTER_TRACKS[0],
              weatherRef.current,
            );
            engineRef.current?.enterTitleMode(carRef.current);
          }
        }
      };
    };

    connect();
    return () => {
      closedByUnmount = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [fetchTracks, authIdentityKey]);

  const startSoloRace = useCallback(
    (trackToUse?: TrackDefinition) => {
      const trk =
        trackToUse ??
        tracksRef.current.find((t) => t.id === selectedTrackIdRef.current) ??
        STARTER_TRACKS[0];
      setIsOnlineRace(false);
      setIsOpenWorldActive(false);
      setHudSettingsOpen(false);
      setScreen('playing');
      engineRef.current?.startSoloRace(
        playerNameRef.current,
        carRef.current,
        trk,
        3,
        5,
        weatherRef.current,
      );
    },
    [],
  );

  const startSoloOpenWorld = useCallback(() => {
    setIsOnlineRace(false);
    setIsOpenWorldActive(true);
    setHudSettingsOpen(false);
    setScreen('playing');
    engineRef.current?.startSoloOpenWorld(
      playerNameRef.current,
      carRef.current,
      weatherRef.current,
      5,
    );
  }, []);

  const handleWarpOpenWorldZone = useCallback(
    (zone: TrackTheme) => {
      engineRef.current?.warpOpenWorldZone(zone);
      if (isOnlineRace) {
        sendWs({ type: 'openworld:warp', zone });
      }
    },
    [isOnlineRace, sendWs],
  );

  const handleChangeOpenWorldWeather = useCallback(
    (nextWeather: WeatherPreset) => {
      weatherLockedRef.current = true;
      setWeather(nextWeather);
      engineRef.current?.setWeather(nextWeather);
      if (isOnlineRace) {
        sendWs({ type: 'openworld:weather', weather: nextWeather });
      }
    },
    [isOnlineRace, sendWs],
  );

  // Mount Three.js RaceEngine once inside isolated sibling container (deferred while on a 404 route)
  useEffect(() => {
    if (notFoundRoute) return;
    const mount = canvasMountRef.current;
    if (!mount) return;

    const engine = new RaceEngine(
      mount,
      (nextHud) => {
        setHud(nextHud);
        if (nextHud.status === 'finished' && screenRef.current === 'playing') {
          setScreen('gameover');
        }
      },
      (input: RaceInput, sequence: number) => {
        sendWs({ type: 'race:input', input, sequence });
      },
      (loading: boolean) => {
        setModelLoading(loading);
      },
      (perf: PerformanceTelemetrySnapshot) => {
        setPerfTelemetry(perf);
      },
      (lost: boolean) => {
        setWebglContextLost(lost);
      },
    );
    engine.setRecoveryHandler(() => {
      sendWs({ type: 'race:recover' });
    });
    engineRef.current = engine;

    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const autostart = params.get('autostart') === '1';

    Promise.all([
      fetchTracks(),
      engine.preloadInitialAssets(carRef.current, (info) => {
        if (!cancelled) setLoadProgress(info);
      }),
    ]).then(() => {
      if (cancelled) return;
      window.setTimeout(() => {
        if (cancelled) return;
        if (autostart) {
          const paramWeather = params.get('weather');
          const hasValidParam = isWeatherPreset(paramWeather);
          const startWeather = hasValidParam
            ? normalizeWeatherPreset(paramWeather, STARTER_TRACKS[0].theme)
            : weatherRef.current;
          if (hasValidParam) {
            weatherLockedRef.current = true;
            setWeather(startWeather);
          }
          setIsOnlineRace(false);
          setScreen('playing');
          engine.startSoloRace(
            playerNameRef.current,
            carRef.current,
            STARTER_TRACKS[0],
            3,
            5,
            startWeather,
          );
        } else {
          setScreen('title');
          setResourcesReady(true);
        }
      }, 220);
    });

    return () => {
      cancelled = true;
      engine.dispose();
      engineRef.current = null;
    };
  }, [fetchTracks, sendWs, notFoundRoute]);

  // Global keyboard shortcuts (Title Enter/Space start, Esc/P Pause, M Mute)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (typing) return;

      if (activeAuthViewRef.current) {
        return;
      }

      if (screenRef.current === 'title' && titleSettingsOpenRef.current) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setTitleSettingsOpen(false);
        } else if (e.code === 'KeyM') {
          const nextMuted = !soundEngine.isMuted();
          soundEngine.setMuted(nextMuted);
          setMuted(nextMuted);
          setVolume(soundEngine.getVolume());
          setAudioMix(soundEngine.getMix());
        }
        return;
      }

      if (screenRef.current === 'playing' && hudSettingsOpenRef.current && e.code === 'Escape') {
        e.preventDefault();
        setHudSettingsOpen(false);
        engineRef.current?.setPaused(false);
        return;
      }

      if (screenRef.current === 'title' && (e.code === 'Enter' || e.code === 'Space')) {
        e.preventDefault();
        startSoloRace();
      } else if (screenRef.current === 'map' && e.code === 'Escape') {
        e.preventDefault();
        setScreen('title');
      } else if (screenRef.current === 'playing' && (e.code === 'Escape' || e.code === 'KeyP')) {
        e.preventDefault();
        setScreen('paused');
        engineRef.current?.setPaused(true);
      } else if (screenRef.current === 'paused' && (e.code === 'Escape' || e.code === 'KeyP')) {
        e.preventDefault();
        setScreen('playing');
        engineRef.current?.setPaused(false);
      } else if (e.code === 'KeyM') {
        const nextMuted = !soundEngine.isMuted();
        soundEngine.setMuted(nextMuted);
        setMuted(nextMuted);
        setVolume(soundEngine.getVolume());
        setAudioMix(soundEngine.getMix());
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startSoloRace]);

  const handleToggleMute = useCallback(() => {
    const next = !soundEngine.isMuted();
    soundEngine.setMuted(next);
    setMuted(next);
    setVolume(soundEngine.getVolume());
    setAudioMix(soundEngine.getMix());
  }, []);

  const handleChangeVolume = useCallback((nextVolume: number) => {
    soundEngine.setVolume(nextVolume);
    setVolume(soundEngine.getVolume());
    setAudioMix(soundEngine.getMix());
    setMuted(soundEngine.isMuted());
  }, []);

  const handleChangeChannelVolume = useCallback((channel: AudioChannelId, nextVolume: number) => {
    soundEngine.setChannelVolume(channel, nextVolume);
    setAudioMix(soundEngine.getMix());
    setVolume(soundEngine.getVolume());
    setMuted(soundEngine.isMuted());
  }, []);

  const handleChangeGraphicsQuality = useCallback((quality: GraphicsQuality) => {
    setGraphicsQuality(quality);
    engineRef.current?.setGraphicsQuality(quality);
  }, []);

  const handleToggleHudSettings = useCallback((open: boolean) => {
    setHudSettingsOpen(open);
    if (screenRef.current === 'playing') {
      engineRef.current?.setPaused(open);
    }
  }, []);

  const handleVirtualControl = useCallback((control: VirtualControlKey, pressed: boolean) => {
    engineRef.current?.setVirtualControl(control, pressed);
  }, []);

  const handleSelectTrack = (id: string) => {
    setSelectedTrackId(id);
    const trk = tracks.find((t) => t.id === id);
    if (!trk) return;
    const nextWeather = weatherLockedRef.current
      ? weather
      : getDefaultWeatherForTheme(trk.theme);
    if (!weatherLockedRef.current) {
      setWeather(nextWeather);
    }
    if (screen === 'title' || screen === 'map') {
      engineRef.current?.loadTrack(trk, nextWeather);
      engineRef.current?.enterTitleMode(car);
    }
  };

  const handleSelectWeather = (nextWeather: WeatherPreset) => {
    weatherLockedRef.current = true;
    setWeather(nextWeather);
    engineRef.current?.setWeather(nextWeather);
  };

  const handleChangeCar = (nextCar: VehicleConfig) => {
    setCar(nextCar);
    if (screen === 'garage') {
      engineRef.current?.updateGarageCar(nextCar);
    }
    if (room) {
      sendWs({ type: 'room:update_car', name: playerName, car: nextCar });
    }
    if (isAuthenticated) {
      void updateProfile({ carConfig: nextCar });
    }
  };

  const handleExitToTitle = () => {
    if (room) {
      sendWs({ type: 'room:leave' });
      setRoom(null);
      roomRef.current = null;
    }
    setIsOnlineRace(false);
    setIsOpenWorldActive(false);
    setScreen('title');
    engineRef.current?.loadTrack(selectedTrack, weather);
    engineRef.current?.enterTitleMode(car);
  };

  const handleReturnHomeFrom404 = useCallback(() => {
    if (window.location.pathname !== '/' || window.location.search) {
      window.history.pushState({}, '', '/');
    }
    setNotFoundPath(null);
    setNotFoundReason(null);
  }, []);

  const handleGoBackFrom404 = useCallback(() => {
    const hasInAppReferrer =
      typeof document !== 'undefined' &&
      Boolean(document.referrer) &&
      document.referrer.startsWith(window.location.origin);
    if (hasInAppReferrer && window.history.length > 1) {
      window.history.back();
    } else {
      handleReturnHomeFrom404();
    }
  }, [handleReturnHomeFrom404]);

  if (notFoundRoute) {
    return (
      <NotFoundPage
        attemptedPath={notFoundPath ?? (window.location.pathname + window.location.search)}
        reason={notFoundReason ?? undefined}
        onReturnHome={handleReturnHomeFrom404}
        onGoBack={handleGoBackFrom404}
      />
    );
  }

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#11151c]">
      {/* Isolated WebGL Viewport Container */}
      <div
        ref={canvasMountRef}
        data-testid="race-canvas-container"
        className="absolute inset-0 w-full h-full"
      />

      {screen === 'loading' && <LoadingScreen progress={loadProgress} />}

      {webglContextLost && (
        <div
          role="alert"
          className="fixed inset-0 z-[120] flex items-center justify-center bg-[#0b0e14]/90 backdrop-blur-md p-6"
        >
          <div className="max-w-md w-full rounded-xl border border-amber-400/35 bg-[#121722] p-6 text-center shadow-2xl">
            <h2 className="font-display text-lg font-bold tracking-wider uppercase text-amber-300 mb-2">
              3D Graphics Context Paused
            </h2>
            <p className="text-sm text-slate-300 mb-5">
              Your device GPU reset the WebGL context. Waiting to restore automatically — or reload to resume immediately.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-2.5 rounded-lg bg-[#e83820] hover:bg-[#ff462d] text-white text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer"
            >
              Reload Renderer
            </button>
          </div>
        </div>
      )}

      {screen === 'title' && (
        <TitleOverlay
          onQuickRace={() => {
            setTitleSettingsOpen(false);
            startSoloRace();
          }}
          onOpenWorld={() => {
            setTitleSettingsOpen(false);
            startSoloOpenWorld();
          }}
          onOpenMultiplayer={() => {
            setTitleSettingsOpen(false);
            setLobbyError(null);
            setScreen('lobby');
          }}
          onOpenGarage={() => {
            setTitleSettingsOpen(false);
            setScreen('garage');
            engineRef.current?.enterGarageMode(car, playerName);
            engineRef.current?.startGarageThumbnailGeneration(car.modelId, setCarThumbnails);
          }}
          onOpenMap={() => {
            setTitleSettingsOpen(false);
            setScreen('map');
          }}
          onOpenStudio={() => {
            setTitleSettingsOpen(false);
            setEditingStudioTrack(null);
            setScreen('studio');
          }}
          onOpenSettings={() => {
            setTitleSettingsSection('profile');
            setTitleSettingsOpen(true);
          }}
          onOpenProfile={() => {
            setTitleSettingsSection('profile');
            setTitleSettingsOpen(true);
          }}
          muted={muted}
          onToggleMute={handleToggleMute}
          fps={perfTelemetry.fps}
        />
      )}

      <Suspense fallback={null}>
        {screen === 'title' && titleSettingsOpen && (
          <TitleSettingsModal
            initialSection={titleSettingsSection}
            isAuthenticated={isAuthenticated}
            onOpenLogin={() => {
              setTitleSettingsOpen(false);
              openAuthView('login');
            }}
            playerName={playerName}
            onChangePlayerName={(name) => {
              setPlayerName(name);
              if (room) sendWs({ type: 'room:update_car', name, car });
            }}
            graphicsQuality={graphicsQuality}
            onChangeGraphicsQuality={handleChangeGraphicsQuality}
            volume={volume}
            audioMix={audioMix}
            muted={muted}
            onChangeVolume={handleChangeVolume}
            onChangeChannelVolume={handleChangeChannelVolume}
            onToggleMute={handleToggleMute}
            perfTelemetry={perfTelemetry}
            onModifyPublishedTrack={(trackToEdit) => {
              setTitleSettingsOpen(false);
              setEditingStudioTrack(trackToEdit);
              setScreen('studio');
            }}
            onDeletePublishedTrack={(deletedId) => {
              setTracks((prev) => prev.filter((t) => t.id !== deletedId));
              if (selectedTrackIdRef.current === deletedId) {
                const fallback = STARTER_TRACKS[0];
                setSelectedTrackId(fallback.id);
                const nextWeather = weatherLockedRef.current
                  ? weatherRef.current
                  : getDefaultWeatherForTheme(fallback.theme);
                if (!weatherLockedRef.current) setWeather(nextWeather);
                engineRef.current?.loadTrack(fallback, nextWeather);
                engineRef.current?.enterTitleMode(carRef.current);
              }
              void fetchTracks();
            }}
            onClose={() => setTitleSettingsOpen(false)}
          />
        )}

        {screen === 'map' && (
          <MapSelectModal
            tracks={tracks}
            selectedTrackId={selectedTrackId}
            onSelectTrack={handleSelectTrack}
            weather={weather}
            onSelectWeather={handleSelectWeather}
            onClose={() => setScreen('title')}
          />
        )}

        {screen === 'garage' && (
          <GarageModal
            car={car}
            playerName={playerName}
            modelLoading={modelLoading}
            thumbnails={carThumbnails}
            onChangeName={(name) => {
              setPlayerName(name);
              engineRef.current?.setGarageDriverName(name);
              if (room) sendWs({ type: 'room:update_car', name, car });
            }}
            onChangeCar={handleChangeCar}
            onCameraFocus={(focus) => {
              engineRef.current?.setGarageCameraFocus(focus);
            }}
            onStatsBoundsChange={(rightPx) => {
              engineRef.current?.setGarageStatsRightPx(rightPx);
            }}
            onClose={() => {
              engineRef.current?.setGarageCameraFocus('overview');
              engineRef.current?.stopGarageThumbnailGeneration();
              setScreen('title');
              engineRef.current?.enterTitleMode(car);
            }}
          />
        )}

        {screen === 'studio' && (
          <TrackBuilderStudio
            key={editingStudioTrack?.id ?? 'new-studio'}
            authorName={user?.name || playerName}
            isAuthenticated={isAuthenticated}
            onRequireAuth={() =>
              openAuthView(
                'login',
                'Sign in to publish your circuit globally and receive a permanent Map Code.',
              )
            }
            editingTrack={editingStudioTrack}
            onTrackPublished={(newTrack) => {
              const nextWeather = weatherLockedRef.current
                ? weather
                : getDefaultWeatherForTheme(newTrack.theme);
              if (!weatherLockedRef.current) {
                setWeather(nextWeather);
              }
              setTracks((prev) => [newTrack, ...prev.filter((t) => t.id !== newTrack.id)]);
              setSelectedTrackId(newTrack.id);
              setEditingStudioTrack(null);
              setScreen('title');
              engineRef.current?.loadTrack(newTrack, nextWeather);
              engineRef.current?.enterTitleMode(car);
              void fetchTracks();
            }}
            onTrackUpdated={(updatedTrack) => {
              const nextWeather = weatherLockedRef.current
                ? weather
                : getDefaultWeatherForTheme(updatedTrack.theme);
              if (!weatherLockedRef.current) {
                setWeather(nextWeather);
              }
              setTracks((prev) => {
                const exists = prev.some((t) => t.id === updatedTrack.id);
                return exists
                  ? prev.map((t) => (t.id === updatedTrack.id ? updatedTrack : t))
                  : [updatedTrack, ...prev];
              });
              setSelectedTrackId(updatedTrack.id);
              setEditingStudioTrack(null);
              setScreen('title');
              engineRef.current?.loadTrack(updatedTrack, nextWeather);
              engineRef.current?.enterTitleMode(car);
              void fetchTracks();
            }}
            onClose={() => {
              setEditingStudioTrack(null);
              setScreen('title');
            }}
          />
        )}

        {screen === 'lobby' && (
          <LobbyModal
            room={room}
            playerId={playerId}
            playerName={playerName}
            tracks={tracks}
            error={lobbyError}
            connected={wsConnected}
            onChangeName={(name) => {
              setPlayerName(name);
              if (room) sendWs({ type: 'room:update_car', name, car });
            }}
            onCreateRoom={() => {
              setLobbyError(null);
              sendWs({
                type: 'room:create',
                name: playerName,
                car,
                trackId: selectedTrackId,
                weather,
              });
            }}
            onJoinRoom={(code) => {
              setLobbyError(null);
              sendWs({ type: 'room:join', code, name: playerName, car });
            }}
            onLeaveRoom={() => {
              sendWs({ type: 'room:leave' });
              setRoom(null);
              roomRef.current = null;
            }}
            onUpdateConfig={(patch) => sendWs({ type: 'room:update_config', config: patch })}
            onToggleReady={(ready) => sendWs({ type: 'room:ready', ready })}
            onStartRace={() => sendWs({ type: 'room:start' })}
            onClose={() => setScreen('title')}
          />
        )}

        {(screen === 'playing' || screen === 'paused') && (
          <RaceHud
            hud={hud}
            track={selectedTrack}
            fps={perfTelemetry.fps}
            perfTelemetry={perfTelemetry}
            graphicsQuality={graphicsQuality}
            volume={volume}
            audioMix={audioMix}
            muted={muted}
            hudSettings={hudSettings}
            settingsOpen={hudSettingsOpen}
            activeWeather={weather}
            onChangeGraphicsQuality={handleChangeGraphicsQuality}
            onChangeVolume={handleChangeVolume}
            onChangeChannelVolume={handleChangeChannelVolume}
            onChangeHudSettings={setHudSettings}
            onToggleSettings={handleToggleHudSettings}
            onToggleMute={handleToggleMute}
            onPause={() => {
              setHudSettingsOpen(false);
              setScreen('paused');
              engineRef.current?.setPaused(true);
            }}
            onCycleCamera={() => {
              engineRef.current?.cycleCameraMode();
            }}
            onManualRecovery={() => {
              engineRef.current?.triggerManualRecovery();
            }}
            onToggleDrift={() => {
              engineRef.current?.toggleDriftMode();
            }}
            onTriggerNitro={() => {
              engineRef.current?.triggerNitro();
            }}
            onMobileDash={(dir) => engineRef.current?.triggerMobileDash(dir)}
            onVirtualControl={handleVirtualControl}
            onWarpZone={handleWarpOpenWorldZone}
            onChangeOpenWorldWeather={handleChangeOpenWorldWeather}
          />
        )}

        {screen === 'paused' && (
          <PauseModal
            isOnline={isOnlineRace}
            isOpenWorld={isOpenWorldActive}
            isHost={Boolean(room && playerId && room.hostId === playerId)}
            onResume={() => {
              setScreen('playing');
              engineRef.current?.setPaused(false);
            }}
            onRestart={() => (isOpenWorldActive ? startSoloOpenWorld() : startSoloRace())}
            onReturnToLobby={() => sendWs({ type: 'room:rematch' })}
            onExitToTitle={handleExitToTitle}
          />
        )}

        {screen === 'gameover' && (
          <ResultsModal
            standings={hud.standings}
            localId={isOnlineRace && playerId ? playerId : 'player'}
            isOnline={isOnlineRace}
            isHost={Boolean(room && playerId && room.hostId === playerId)}
            onPlayAgain={() => startSoloRace()}
            onReturnToLobby={() => sendWs({ type: 'room:rematch' })}
            onExitToTitle={handleExitToTitle}
          />
        )}

        {activeAuthView === 'login' && <LoginView />}
        {activeAuthView === 'register' && <RegisterView />}
        {activeAuthView === 'forgot-password' && <PasswordResetView mode="forgot" />}
        {activeAuthView === 'reset-password' && <PasswordResetView mode="reset" />}
      </Suspense>
    </div>
  );
}
