import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Globe,
  Pencil,
  Play,
  Redo2,
  Save,
  Sliders,
  Trash2,
  Undo2,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/authApi';
import type { PublishedPlacedProp, TrackDefinition, TrackTheme } from '../shared/types';
import type {
  AppStage,
  CameraPreset,
  DriveTelemetry,
  EnvironmentConfig,
  GLBAssetCatalogItem,
  PlacedProp,
  SavedProject,
  TrackConfig,
  TransformMode,
  TransformSpace,
} from './types/track';
import { glbFactory } from './engine/glbFactory';
import {
  buildWorldOBBs,
  computeSurfaceMetricsForTrack,
  getCachedLocalColliders,
  resolvePropPlacementAndBounds,
  sampleTrackSurfaceAt,
  WORLD_BOUNDARY_RADIUS,
  type TrackSurfaceMetrics,
  type WorldOBB,
} from './engine/physicsColliders';
import {
  buildTrackCurve3D,
  MAX_STUDIO_BOOST_PADS,
  normalizeBoostPadT,
  resolveTrackBoostPads,
  sampleTrackLUT,
  type TrackSample,
} from './utils/spline';
import { DrawCanvas2D } from './components/DrawCanvas2D';
import { Viewport3D, type Viewport3DHandle } from './components/Viewport3D';
import { BottomAssetDock } from './components/BottomAssetDock';
import { BoostPadsEditor } from './components/BoostPadsEditor';
import { DriveMinimap } from './components/DriveMinimap';
import { EnvironmentPanel } from './components/EnvironmentPanel';
import { ProjectModal, type EditingPublishedMeta } from './components/ProjectModal';
import {
  clearTrackStudioAutosave,
  deleteLocalStudioDraft,
  INITIAL_STUDIO_ENV,
  INITIAL_STUDIO_TRACK,
  loadAutoSavedWorkspace,
  loadLocalStudioDrafts,
  persistAutoSavedWorkspace,
  saveLocalStudioDrafts,
  type InitialWorkspace,
} from './utils/localDrafts';

export interface TrackBuilderStudioProps {
  authorName: string;
  isAuthenticated?: boolean;
  onRequireAuth?: () => void;
  editingTrack?: TrackDefinition | null;
  onTrackPublished: (track: TrackDefinition) => void;
  onTrackUpdated?: (track: TrackDefinition) => void;
  onClose: () => void;
}

function hydrateBuilderTrackFromDefinition(def: TrackDefinition): TrackConfig {
  const hydratedBoosts = Array.isArray(def.boostPads)
    ? def.boostPads
        .filter((t) => typeof t === 'number' && Number.isFinite(t))
        .map(normalizeBoostPadT)
        .slice(0, MAX_STUDIO_BOOST_PADS)
    : undefined;
  if (def.builderTrack && Array.isArray(def.builderTrack.points) && def.builderTrack.points.length >= 4) {
    return {
      ...INITIAL_STUDIO_TRACK,
      ...def.builderTrack,
      boostPads: hydratedBoosts ?? def.builderTrack.boostPads ?? INITIAL_STUDIO_TRACK.boostPads,
    };
  }
  const pts = def.controlPoints ?? [];
  if (pts.length >= 4) {
    let maxCoord = 1;
    for (const p of pts) {
      maxCoord = Math.max(maxCoord, Math.abs(p.x), Math.abs(p.z));
    }
    const worldScale = Math.max(60, Math.round(maxCoord * 2.2));
    const normalized = pts.map((p) => ({
      x: p.x / worldScale,
      y: p.z / worldScale,
    }));
    return {
      points: normalized,
      width: def.roadWidth || 16,
      curbStyle: def.curbStyle ?? 'red-white',
      elevationScale: def.elevationScale ?? 2.5,
      worldScale,
      closed: true,
      boostPads: hydratedBoosts ?? INITIAL_STUDIO_TRACK.boostPads,
    };
  }
  return INITIAL_STUDIO_TRACK;
}

function mapBiomeToTrackTheme(env: EnvironmentConfig): TrackTheme {
  switch (env.biome) {
    case 'alpine':
    case 'sunset':
    case 'midnight':
    case 'coastal':
    case 'sakura':
      return env.biome;
    case 'desert-canyon':
      return 'sunset';
    case 'night-tarmac':
      return 'midnight';
    case 'studio-concrete':
      return env.lightingPreset === 'night' ? 'midnight' : 'alpine';
    case 'gp-turf':
    default:
      return env.lightingPreset === 'night'
        ? 'midnight'
        : env.lightingPreset === 'sunset'
          ? 'sunset'
          : 'alpine';
  }
}

function formatLapTime(ms: number): string {
  const totalSeconds = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.floor(totalSeconds % 60);
  const hundredths = Math.floor((ms % 1000) / 10);
  return `${mins}:${secs.toString().padStart(2, '0')}.${hundredths
    .toString()
    .padStart(2, '0')}`;
}

const AUTOSAVE_INTERVAL_MS = 60_000;

function computeWorkspaceSignature(params: {
  track: TrackConfig;
  environment: EnvironmentConfig;
  props: PlacedProp[];
  projectName: string;
  freeBlendMode: boolean;
}): string {
  return JSON.stringify(params);
}

export const TrackBuilderStudio: React.FC<TrackBuilderStudioProps> = ({
  authorName,
  isAuthenticated = false,
  onRequireAuth,
  editingTrack = null,
  onTrackPublished,
  onTrackUpdated,
  onClose,
}) => {
  const [initialWorkspace] = useState<InitialWorkspace>(() => {
    if (editingTrack) {
      const autosavedForTrack = loadAutoSavedWorkspace(editingTrack.id);
      if (autosavedForTrack.restored) {
        return autosavedForTrack;
      }
      const hydratedTrack = hydrateBuilderTrackFromDefinition(editingTrack);
      return {
        version: 1,
        updatedAt: Date.now(),
        stage: hydratedTrack.points.length >= 4 ? 'edit' : 'draw',
        projectName: editingTrack.name,
        track: hydratedTrack,
        environment: editingTrack.builderEnvironment
          ? { ...INITIAL_STUDIO_ENV, ...editingTrack.builderEnvironment }
          : INITIAL_STUDIO_ENV,
        props: Array.isArray(editingTrack.placedProps)
          ? editingTrack.placedProps.map((p) => ({
              instanceId: p.instanceId,
              assetId: p.assetId,
              name: p.name,
              position: p.position,
              rotation: p.rotation,
              scale: p.scale,
              allowOverlap: p.allowOverlap,
              allowSink: p.allowSink,
              solidPhysics: p.solidPhysics,
            }))
          : [],
        freeBlendMode: false,
        sourceTrackId: editingTrack.id,
        sourceMapCode: editingTrack.mapCode,
        sourceVersion: editingTrack.version ?? 1,
        restored: false,
      };
    }
    return loadAutoSavedWorkspace();
  });
  const [stage, setStage] = useState<AppStage>(initialWorkspace.stage);
  const [track, setTrack] = useState<TrackConfig>(initialWorkspace.track);
  const [environment, setEnvironment] = useState<EnvironmentConfig>(initialWorkspace.environment);

  // GLB Asset Catalog
  const [catalog, setCatalog] = useState<GLBAssetCatalogItem[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(true);
  const [studioPreloadProgress, setStudioPreloadProgress] = useState<{
    loaded: number;
    total: number;
  } | null>(null);

  // Placed 3D GLB Props + Undo/Redo History
  const [propsList, setPropsList] = useState<PlacedProp[]>(initialWorkspace.props);
  const [undoStack, setUndoStack] = useState<PlacedProp[][]>([]);
  const [redoStack, setRedoStack] = useState<PlacedProp[][]>([]);

  // Selection, Placement & Transform Controls
  const [selectedPropId, setSelectedPropId] = useState<string | null>(null);
  const [placementAssetId, setPlacementAssetId] = useState<string | null>(null);
  const [transformMode, setTransformMode] = useState<TransformMode>('translate');
  const [transformSpace, setTransformSpace] = useState<TransformSpace>('world');
  const [isDockCollapsed, setIsDockCollapsed] = useState(true);
  const [isTopMenuOpen, setIsTopMenuOpen] = useState(false);
  const [isLeftRailOpen, setIsLeftRailOpen] = useState(false);
  const [activeCamPreset, setActiveCamPreset] = useState<CameraPreset>('orbit');
  const [freeBlendMode, setFreeBlendMode] = useState(initialWorkspace.freeBlendMode);

  // Popovers & Modals
  const [showEnvPanel, setShowEnvPanel] = useState(false);
  const [showBoostPanel, setShowBoostPanel] = useState(false);
  const [isPlacingBoost, setIsPlacingBoost] = useState(false);
  const [showProjectModal, setShowProjectModal] = useState(false);
  const [showExitPrompt, setShowExitPrompt] = useState(false);
  const [exitNameInput, setExitNameInput] = useState(initialWorkspace.projectName);
  const [isSavingOnExit, setIsSavingOnExit] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState<boolean>(
    () => initialWorkspace.restored,
  );
  const [projectName, setProjectName] = useState(initialWorkspace.projectName);
  const [activeProjectId, setActiveProjectId] = useState<string | undefined>(
    initialWorkspace.sourceProjectId,
  );
  const [editingTrackMeta, setEditingTrackMeta] = useState<EditingPublishedMeta | null>(() => {
    if (editingTrack) {
      return {
        id: editingTrack.id,
        mapCode: editingTrack.mapCode ?? 'CUSTOM',
        version: editingTrack.version ?? 1,
      };
    }
    if (initialWorkspace.sourceTrackId && initialWorkspace.sourceMapCode) {
      return {
        id: initialWorkspace.sourceTrackId,
        mapCode: initialWorkspace.sourceMapCode,
        version: initialWorkspace.sourceVersion ?? 1,
      };
    }
    return null;
  });
  const [savedProjects, setSavedProjects] = useState<SavedProject[]>(() => loadLocalStudioDrafts());

  // Test-Drive Telemetry
  const [telemetry, setTelemetry] = useState<DriveTelemetry>({
    speedKmh: 0,
    lap: 1,
    currentLapMs: 0,
    bestLapMs: null,
    onTrack: true,
    cameraMode: 'chase',
    playerX: 0,
    playerZ: 0,
    playerYaw: 0,
  });

  // Toast feedback
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const viewportRef = useRef<Viewport3DHandle>(null);
  const requestedThumbsRef = useRef(new Set<string>());

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    fetch('/api/drafts', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { drafts?: SavedProject[] } | null) => {
        if (cancelled || !data || !Array.isArray(data.drafts)) return;
        setSavedProjects((prev) => {
          const merged = [...data.drafts!];
          for (const localItem of prev) {
            if (!merged.some((d) => d.id === localItem.id)) {
              merged.push(localItem);
            }
          }
          return merged.slice(0, 20);
        });
      })
      .catch(() => {
        // Fallback silently to local device drafts if offline
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  // Autosave refs & baseline tracking
  const suppressAutosaveRef = useRef(false);
  const savedBaselineRef = useRef<string>(
    initialWorkspace.restored
      ? ''
      : computeWorkspaceSignature({
          track: initialWorkspace.track,
          environment: initialWorkspace.environment,
          props: initialWorkspace.props,
          projectName: initialWorkspace.projectName,
          freeBlendMode: initialWorkspace.freeBlendMode,
        }),
  );
  const hasUnsavedChangesRef = useRef(hasUnsavedChanges);
  hasUnsavedChangesRef.current = hasUnsavedChanges;
  const workspaceRef = useRef({
    stage,
    projectName,
    track,
    environment,
    props: propsList,
    freeBlendMode,
    sourceProjectId: activeProjectId,
    sourceTrackId: editingTrackMeta?.id,
    sourceMapCode: editingTrackMeta?.mapCode,
    sourceVersion: editingTrackMeta?.version,
  });
  workspaceRef.current = {
    stage,
    projectName,
    track,
    environment,
    props: propsList,
    freeBlendMode,
    sourceProjectId: activeProjectId,
    sourceTrackId: editingTrackMeta?.id,
    sourceMapCode: editingTrackMeta?.mapCode,
    sourceVersion: editingTrackMeta?.version,
  };

  const persistAutoSave = useCallback(() => {
    if (suppressAutosaveRef.current) return;
    persistAutoSavedWorkspace(workspaceRef.current);
  }, []);

  // Notify if an autosaved editing session was restored
  useEffect(() => {
    if (initialWorkspace.restored) {
      notify('Restored your autosaved studio session');
    }
  }, [initialWorkspace.restored, notify]);

  // Track dirty status relative to last explicitly saved/loaded/opened baseline
  useEffect(() => {
    const currentSig = computeWorkspaceSignature({
      track,
      environment,
      props: propsList,
      projectName,
      freeBlendMode,
    });
    const isDirty = currentSig !== savedBaselineRef.current;
    setHasUnsavedChanges(isDirty);
    hasUnsavedChangesRef.current = isDirty;
  }, [track, environment, propsList, projectName, freeBlendMode]);

  // Immediate autosave on edits (stage, props, freeBlend, project metadata)
  const didMountImmediateRef = useRef(false);
  useEffect(() => {
    if (!didMountImmediateRef.current) {
      didMountImmediateRef.current = true;
      return;
    }
    if (suppressAutosaveRef.current) return;
    const currentSig = computeWorkspaceSignature({
      track: workspaceRef.current.track,
      environment: workspaceRef.current.environment,
      props: propsList,
      projectName,
      freeBlendMode,
    });
    if (currentSig !== savedBaselineRef.current) {
      persistAutoSave();
    }
  }, [
    stage,
    projectName,
    propsList,
    freeBlendMode,
    activeProjectId,
    editingTrackMeta,
    persistAutoSave,
  ]);

  // Debounced autosave for sliders and track/environment tuning
  const didMountSliderRef = useRef(false);
  useEffect(() => {
    if (!didMountSliderRef.current) {
      didMountSliderRef.current = true;
      return;
    }
    if (suppressAutosaveRef.current) return;
    const timer = window.setTimeout(() => {
      if (!suppressAutosaveRef.current && hasUnsavedChangesRef.current) {
        persistAutoSave();
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [track, environment, persistAutoSave]);

  // Periodic 60-second timer + visibility/unload autosave flush
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (!suppressAutosaveRef.current && hasUnsavedChangesRef.current) {
        persistAutoSave();
      }
    }, AUTOSAVE_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'hidden' &&
        !suppressAutosaveRef.current &&
        hasUnsavedChangesRef.current
      ) {
        persistAutoSave();
      }
    };
    const onBeforeUnload = () => {
      if (!suppressAutosaveRef.current && hasUnsavedChangesRef.current) {
        persistAutoSave();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [persistAutoSave]);

  const finishExitStudio = useCallback(() => {
    glbFactory.releaseStudioMemory();
    onClose();
  }, [onClose]);

  const handleRequestExitStudio = useCallback(() => {
    setIsTopMenuOpen(false);
    setShowEnvPanel(false);
    setShowBoostPanel(false);
    setIsPlacingBoost(false);
    const hasMapContent = track.points.length >= 4 || propsList.length > 0;
    if (hasUnsavedChangesRef.current && hasMapContent) {
      setExitNameInput(projectName || 'Grand Prix Circuit');
      setShowExitPrompt(true);
      return;
    }
    suppressAutosaveRef.current = true;
    clearTrackStudioAutosave();
    finishExitStudio();
  }, [track.points.length, propsList.length, projectName, finishExitStudio]);

  const handleUnsaveAndExit = useCallback(() => {
    suppressAutosaveRef.current = true;
    clearTrackStudioAutosave();
    setShowExitPrompt(false);
    finishExitStudio();
  }, [finishExitStudio]);

  // Preload all Studio 3D GLB models on open and release Studio GPU memory cleanly on unmount
  useEffect(() => {
    let mounted = true;
    glbFactory
      .initialize()
      .then((items) => {
        if (!mounted) return;
        setCatalog([...items]);
        setIsLoadingCatalog(false);
        return glbFactory.preloadStudioCatalog((loaded, total) => {
          if (!mounted) return;
          setStudioPreloadProgress(loaded >= total ? null : { loaded, total });
        });
      })
      .then(() => {
        if (mounted) setStudioPreloadProgress(null);
      })
      .catch(() => {
        if (mounted) {
          setIsLoadingCatalog(false);
          setStudioPreloadProgress(null);
        }
      });
    return () => {
      mounted = false;
      glbFactory.releaseStudioMemory();
    };
  }, []);

  const handleRefreshCatalog = useCallback(async () => {
    try {
      const items = await glbFactory.refreshProjectCatalog(true);
      setCatalog([...items]);
    } catch {
      // Ignore refresh failure
    }
  }, []);

  // Auto-detect newly added project GLBs when dock expands or window regains focus
  useEffect(() => {
    if (!isDockCollapsed) {
      void handleRefreshCatalog();
    }
  }, [isDockCollapsed, handleRefreshCatalog]);

  useEffect(() => {
    const onFocus = () => {
      void handleRefreshCatalog();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [handleRefreshCatalog]);

  const handleRequestThumbnail = useCallback((assetId: string) => {
    if (requestedThumbsRef.current.has(assetId)) return;
    requestedThumbsRef.current.add(assetId);
    void glbFactory.requestAssetThumbnail(assetId).then((thumbUrl) => {
      if (!thumbUrl) return;
      setCatalog((prev) =>
        prev.map((item) => (item.id === assetId ? { ...item, thumbnailUrl: thumbUrl } : item)),
      );
    });
  }, []);

  const handleDeleteCustomAsset = useCallback(
    async (assetId: string) => {
      await glbFactory.deleteCustomAsset(assetId);
      setCatalog([...glbFactory.getCatalog()]);
      notify('Removed custom GLB from this device');
    },
    [notify],
  );

  // Commit a prop list change onto the undo stack
  const commitPropsChange = useCallback(
    (updater: (prev: PlacedProp[]) => PlacedProp[]) => {
      setPropsList((prev) => {
        const next = updater(prev);
        setUndoStack((u) => [...u.slice(-29), prev]);
        setRedoStack([]);
        return next;
      });
    },
    [],
  );

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const previous = u[u.length - 1];
      setPropsList((curr) => {
        setRedoStack((r) => [...r, curr]);
        return previous;
      });
      setSelectedPropId(null);
      return u.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const restored = r[r.length - 1];
      setPropsList((curr) => {
        setUndoStack((u) => [...u, curr]);
        return restored;
      });
      setSelectedPropId(null);
      return r.slice(0, -1);
    });
  }, []);

  // Cached continuous track LUT & length-scaled surface metrics for height & bounds queries
  const trackLutRef = useRef<TrackSample[]>([]);
  const surfaceMetricsRef = useRef<TrackSurfaceMetrics>({
    surfaceSize: 1800,
    worldBoundaryRadius: WORLD_BOUNDARY_RADIUS,
    defaultMountainDistance: 385,
    trackExtent: 120,
  });

  useEffect(() => {
    if (track.points.length < 3) {
      trackLutRef.current = [];
      return;
    }
    const prevLut = trackLutRef.current;
    const curve = buildTrackCurve3D(track);
    const totalLength = Math.max(40, curve.getLength());
    const segments = Math.min(360, Math.max(180, Math.round(totalLength * 0.6)));
    const nextLut = sampleTrackLUT(curve, segments);
    trackLutRef.current = nextLut;

    const halfW = track.width * 0.5;
    const curbWidth = track.curbStyle === 'none' ? 0 : 1.15;
    let maxTrackAxis = 20;
    for (let i = 0; i < nextLut.length; i++) {
      const p = nextLut[i].position;
      maxTrackAxis = Math.max(maxTrackAxis, Math.abs(p.x), Math.abs(p.z));
    }
    const trackExtent = maxTrackAxis + halfW + curbWidth + 12;
    surfaceMetricsRef.current = computeSurfaceMetricsForTrack(totalLength, trackExtent);

    const hasCurbs = track.curbStyle !== 'none';
    setPropsList((prev) => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next = prev.map((prop) => {
        if (prop.allowSink) return prop;
        const oldSurfY =
          prevLut.length > 0
            ? sampleTrackSurfaceAt(
                prop.position[0],
                prop.position[2],
                prevLut,
                track.width,
                hasCurbs,
                prop.position[1],
              ).height
            : 0;
        const newSurfY = sampleTrackSurfaceAt(
          prop.position[0],
          prop.position[2],
          nextLut,
          track.width,
          hasCurbs,
          prop.position[1],
        ).height;
        const wasGrounded = Math.abs(prop.position[1] - oldSurfY) < 0.35;
        const nextY = wasGrounded ? newSurfY : Math.max(newSurfY, prop.position[1]);
        if (Math.abs(nextY - prop.position[1]) > 1e-4) {
          changed = true;
          return {
            ...prop,
            position: [prop.position[0], nextY, prop.position[2]] as [number, number, number],
          };
        }
        return prop;
      });
      return changed ? next : prev;
    });
  }, [track]);

  // Transition from 2D drawing canvas to 3D Editor
  const handleEnter3D = useCallback(() => {
    if (track.points.length < 4) return;
    setStage('edit');

    const defaultGantry =
      catalog.find((c) => c.id === 'proj_env_race_drag_start_and_finish_line') ??
      catalog.find((c) => c.category === 'structures');
    if (propsList.length === 0 && defaultGantry) {
      const curve = buildTrackCurve3D(track);
      const startPos = curve.getPointAt(0);
      const startTan = curve.getTangentAt(0).normalize();
      const yaw = Math.atan2(startTan.x, startTan.z);
      const scaleFactor = Number((track.width / 14).toFixed(2));
      const gantry: PlacedProp = {
        instanceId: `prop_${Date.now()}`,
        assetId: defaultGantry.id,
        name: defaultGantry.name,
        position: [startPos.x, startPos.y + 0.08, startPos.z],
        rotation: [0, yaw, 0],
        scale: [scaleFactor, scaleFactor, scaleFactor],
      };
      setPropsList([gantry]);
    }
  }, [track, propsList.length, catalog]);

  const buildOtherWorldBoxes = useCallback(
    (list: PlacedProp[], excludeId?: string): WorldOBB[] => {
      const boxes: WorldOBB[] = [];
      for (const p of list) {
        if (excludeId && p.instanceId === excludeId) continue;
        boxes.push(
          ...buildWorldOBBs(
            p.instanceId,
            getCachedLocalColliders(p.assetId),
            p.position,
            p.rotation[1],
            p.scale,
          ),
        );
      }
      return boxes;
    },
    [],
  );

  const handlePlaceAssetAt = useCallback(
    (assetId: string, position: [number, number, number], rotationY: number) => {
      const meta = catalog.find((c) => c.id === assetId);
      if (!meta) return;
      const s = meta.defaultScale;
      const localBoxes = getCachedLocalColliders(assetId);
      const hasCurbs = track.curbStyle !== 'none';
      const isBlend = freeBlendMode;
      commitPropsChange((prev) => {
        const others = isBlend ? [] : buildOtherWorldBoxes(prev);
        const surf = sampleTrackSurfaceAt(
          position[0],
          position[2],
          trackLutRef.current,
          track.width,
          hasCurbs,
          position[1],
        );
        const minY = isBlend ? -40 : surf.height;
        const resolvedXZ = resolvePropPlacementAndBounds(
          position,
          rotationY,
          [s, s, s],
          localBoxes,
          others,
          minY,
          isBlend,
          surfaceMetricsRef.current.worldBoundaryRadius,
        );
        const finalSurf = sampleTrackSurfaceAt(
          resolvedXZ[0],
          resolvedXZ[2],
          trackLutRef.current,
          track.width,
          hasCurbs,
          resolvedXZ[1],
        );
        const finalMinY = isBlend ? -40 : finalSurf.height;
        const resolvedPos: [number, number, number] = [
          resolvedXZ[0],
          Math.max(finalMinY, resolvedXZ[1]),
          resolvedXZ[2],
        ];
        const instance: PlacedProp = {
          instanceId: `prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          assetId,
          name: meta.name,
          position: resolvedPos,
          rotation: [0, rotationY, 0],
          scale: [s, s, s],
          allowOverlap: isBlend,
          allowSink: isBlend,
          solidPhysics: true,
        };
        setSelectedPropId(instance.instanceId);
        return [...prev, instance];
      });
      setPlacementAssetId(null);
    },
    [catalog, commitPropsChange, buildOtherWorldBoxes, track.width, track.curbStyle, freeBlendMode],
  );

  const handlePlaceBoostAt = useCallback(
    (rawT: number) => {
      const nextT = normalizeBoostPadT(rawT);
      let added = false;
      let duplicate = false;
      let full = false;
      setTrack((prev) => {
        const current = resolveTrackBoostPads(prev);
        if (current.length >= MAX_STUDIO_BOOST_PADS) {
          full = true;
          return prev;
        }
        if (current.some((existing) => Math.abs(existing - nextT) < 0.025)) {
          duplicate = true;
          return prev;
        }
        added = true;
        return {
          ...prev,
          boostPads: [...current, nextT].sort((a, b) => a - b),
        };
      });
      if (full) {
        notify(`Maximum ${MAX_STUDIO_BOOST_PADS} boost pads reached`);
        setIsPlacingBoost(false);
      } else if (duplicate) {
        notify('A boost pad is already right there');
      } else if (added) {
        notify(`Placed Boost Pad at ${Math.round(nextT * 100)}%`);
      }
    },
    [notify],
  );

  const handleQuickPlaceCenter = useCallback(
    (assetId: string) => {
      const offsetX = (Math.random() - 0.5) * 18;
      const offsetZ = (Math.random() - 0.5) * 18;
      const surf = sampleTrackSurfaceAt(
        offsetX,
        offsetZ,
        trackLutRef.current,
        track.width,
        track.curbStyle !== 'none',
      );
      handlePlaceAssetAt(assetId, [offsetX, surf.height, offsetZ], 0);
    },
    [handlePlaceAssetAt, track.width, track.curbStyle],
  );

  const handleCommitPropTransform = useCallback(
    (
      instanceId: string,
      position: [number, number, number],
      rotation: [number, number, number],
      scale: [number, number, number],
      flags?: Partial<Pick<PlacedProp, 'allowOverlap' | 'allowSink' | 'solidPhysics'>>,
    ) => {
      const clampedScale: [number, number, number] = [
        Math.max(0.1, Math.min(30, scale[0])),
        Math.max(0.1, Math.min(30, scale[1])),
        Math.max(0.1, Math.min(30, scale[2])),
      ];
      const hasCurbs = track.curbStyle !== 'none';
      commitPropsChange((prev) => {
        const target = prev.find((p) => p.instanceId === instanceId);
        if (!target) return prev;
        const allowOverlap = (flags?.allowOverlap ?? target.allowOverlap ?? false) || freeBlendMode;
        const allowSink = (flags?.allowSink ?? target.allowSink ?? false) || freeBlendMode;
        const solidPhysics = flags?.solidPhysics ?? target.solidPhysics ?? true;

        const others = allowOverlap ? [] : buildOtherWorldBoxes(prev, instanceId);
        const surf = sampleTrackSurfaceAt(
          position[0],
          position[2],
          trackLutRef.current,
          track.width,
          hasCurbs,
          position[1],
        );
        const minY = allowSink ? -40 : surf.height;
        const resolvedXZ = resolvePropPlacementAndBounds(
          position,
          rotation[1],
          clampedScale,
          getCachedLocalColliders(target.assetId),
          others,
          minY,
          allowOverlap,
          surfaceMetricsRef.current.worldBoundaryRadius,
        );
        const finalSurf = sampleTrackSurfaceAt(
          resolvedXZ[0],
          resolvedXZ[2],
          trackLutRef.current,
          track.width,
          hasCurbs,
          resolvedXZ[1],
        );
        const finalMinY = allowSink ? -40 : finalSurf.height;
        const resolvedPos: [number, number, number] = [
          resolvedXZ[0],
          Math.max(finalMinY, resolvedXZ[1]),
          resolvedXZ[2],
        ];
        return prev.map((p) =>
          p.instanceId === instanceId
            ? {
                ...p,
                position: resolvedPos,
                rotation,
                scale: clampedScale,
                allowOverlap: flags?.allowOverlap ?? p.allowOverlap,
                allowSink: flags?.allowSink ?? p.allowSink,
                solidPhysics,
              }
            : p,
        );
      });
    },
    [commitPropsChange, buildOtherWorldBoxes, track.width, track.curbStyle, freeBlendMode],
  );

  const handleDuplicateProp = useCallback(
    (instanceId: string) => {
      const source = propsList.find((p) => p.instanceId === instanceId);
      if (!source) return;
      const hasCurbs = track.curbStyle !== 'none';
      const allowOverlap = Boolean(source.allowOverlap || freeBlendMode);
      const allowSink = Boolean(source.allowSink || freeBlendMode);
      commitPropsChange((prev) => {
        const others = allowOverlap ? [] : buildOtherWorldBoxes(prev);
        const candX = source.position[0] + 6;
        const candZ = source.position[2] + 6;
        const surf = sampleTrackSurfaceAt(
          candX,
          candZ,
          trackLutRef.current,
          track.width,
          hasCurbs,
          source.position[1],
        );
        const minY = allowSink ? -40 : surf.height;
        const resolvedXZ = resolvePropPlacementAndBounds(
          [candX, allowSink ? source.position[1] : surf.height, candZ],
          source.rotation[1],
          source.scale,
          getCachedLocalColliders(source.assetId),
          others,
          minY,
          allowOverlap,
          surfaceMetricsRef.current.worldBoundaryRadius,
        );
        const finalSurf = sampleTrackSurfaceAt(
          resolvedXZ[0],
          resolvedXZ[2],
          trackLutRef.current,
          track.width,
          hasCurbs,
          resolvedXZ[1],
        );
        const finalMinY = allowSink ? -40 : finalSurf.height;
        const resolvedPos: [number, number, number] = [
          resolvedXZ[0],
          Math.max(finalMinY, resolvedXZ[1]),
          resolvedXZ[2],
        ];
        const dup: PlacedProp = {
          ...source,
          instanceId: `prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          position: resolvedPos,
        };
        setSelectedPropId(dup.instanceId);
        return [...prev, dup];
      });
    },
    [propsList, commitPropsChange, buildOtherWorldBoxes, track.width, track.curbStyle, freeBlendMode],
  );

  const handleConvertMountainsToProps = useCallback(() => {
    const chosenId = environment.mountainAssetId ?? 'proj_env_rocks_peak_cliff_mountain_rock';
    const meta =
      catalog.find((c) => c.id === chosenId) ??
      catalog.find((c) => c.id === 'proj_env_rocks_peak_cliff_mountain_rock') ??
      catalog.find((c) => c.id === 'proj_env_rock_large') ??
      catalog.find((c) => c.category === 'scenery');
    if (!meta) return;

    const ringCount = 16;
    const metrics = surfaceMetricsRef.current;
    const sliderRatio = (environment.mountainDistance ?? 385) / 385;
    const baseRadius = Math.round(
      Math.max(
        metrics.trackExtent + 28,
        Math.min(metrics.worldBoundaryRadius * 0.92, metrics.defaultMountainDistance * sliderRatio),
      ),
    );
    const mScale = environment.mountainScale ?? 1.0;
    const distScale = Math.max(0.45, Math.min(2.4, baseRadius / 385));
    const normScale = Math.max(0.5, ((18 * distScale) / Math.max(1.5, meta.footprintRadius)) * mScale);

    const spawned: PlacedProp[] = [];
    for (let i = 0; i < ringCount; i++) {
      const angle = (i / ringCount) * Math.PI * 2;
      const dist = baseRadius + ((i * 23) % 38) - 19;
      const variance = 0.8 + ((i * 17) % 7) * 0.1;
      const s = Number((normScale * variance).toFixed(2));
      spawned.push({
        instanceId: `mtn_${Date.now()}_${i}`,
        assetId: meta.id,
        name: meta.name,
        position: [
          Number((Math.cos(angle) * dist).toFixed(2)),
          -1.5,
          Number((Math.sin(angle) * dist).toFixed(2)),
        ],
        rotation: [0, angle + ((i * 0.9) % Math.PI), 0],
        scale: [s, s * (0.9 + (i % 3) * 0.15), s],
        allowOverlap: true,
        allowSink: true,
        solidPhysics: true,
      });
    }

    commitPropsChange((prev) => [...prev, ...spawned]);
    setEnvironment((env) => ({ ...env, showMountains: false }));
    setFreeBlendMode(true);
    setShowEnvPanel(false);
    setSelectedPropId(spawned[0]?.instanceId ?? null);
    notify(`Spawned ${ringCount} editable "${meta.name}" mountains (Free Blend ON)`);
  }, [environment, catalog, commitPropsChange, notify]);

  const handleDeleteProp = useCallback(
    (instanceId: string) => {
      commitPropsChange((prev) => prev.filter((p) => p.instanceId !== instanceId));
      setSelectedPropId((curr) => (curr === instanceId ? null : curr));
    },
    [commitPropsChange],
  );

  const handleImportCustomAssets = useCallback(
    async (files: FileList) => {
      const importedNames: string[] = [];
      let lastError = '';
      for (const file of Array.from(files)) {
        try {
          const item = await glbFactory.importCustomGLB(file);
          importedNames.push(item.name);
        } catch (err) {
          console.error('Failed to import 3D asset:', file.name, err);
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (importedNames.length > 0) {
        setCatalog(glbFactory.getCatalog());
        notify(
          importedNames.length === 1
            ? `Uploaded "${importedNames[0]}" — ready in 3D GLB Models`
            : `Uploaded ${importedNames.length} assets — ready in 3D GLB Models`,
        );
      } else if (lastError) {
        notify(lastError.slice(0, 90));
      } else {
        notify('Could not parse selected 3D asset (.glb, .gltf, .obj, .stl, .fbx)');
      }
    },
    [notify],
  );

  const handleSaveProject = useCallback(
    async (name: string) => {
      const id = activeProjectId ?? `proj_${Date.now()}`;
      const existing = savedProjects.find((p) => p.id === id);
      const entry: SavedProject = {
        id,
        name,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        track,
        environment,
        props: propsList,
        ...(editingTrackMeta
          ? {
              sourceTrackId: editingTrackMeta.id,
              mapCode: editingTrackMeta.mapCode,
              version: editingTrackMeta.version,
            }
          : {}),
      };
      const updated = [entry, ...savedProjects.filter((p) => p.id !== id && p.name !== name)].slice(
        0,
        20,
      );
      savedBaselineRef.current = computeWorkspaceSignature({
        track,
        environment,
        props: propsList,
        projectName: name,
        freeBlendMode,
      });
      setHasUnsavedChanges(false);
      hasUnsavedChangesRef.current = false;
      clearTrackStudioAutosave();

      setSavedProjects(updated);
      setActiveProjectId(id);
      setProjectName(name);
      saveLocalStudioDrafts(updated);

      if (isAuthenticated) {
        try {
          const res = await apiFetch(`/api/drafts/${encodeURIComponent(id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(entry),
          });
          if (res.ok) {
            notify(`Saved draft "${name}" to your account`);
            return;
          }
        } catch {
          // keep local copy if cloud save unavailable
        }
      }
      notify(`Saved draft "${name}" to this device`);
    },
    [
      activeProjectId,
      editingTrackMeta,
      track,
      environment,
      propsList,
      freeBlendMode,
      savedProjects,
      isAuthenticated,
      notify,
    ],
  );

  const handleSaveAndExit = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (track.points.length < 4 || isSavingOnExit) return;
      setIsSavingOnExit(true);
      try {
        const trimmed = exitNameInput.trim() || projectName.trim() || 'Untitled Circuit';
        await handleSaveProject(trimmed);
        suppressAutosaveRef.current = true;
        clearTrackStudioAutosave();
        setShowExitPrompt(false);
        finishExitStudio();
      } finally {
        setIsSavingOnExit(false);
      }
    },
    [
      track.points.length,
      isSavingOnExit,
      exitNameInput,
      projectName,
      handleSaveProject,
      finishExitStudio,
    ],
  );

  const handlePublishTrack = useCallback(
    async (nameOverride?: string, forceNew = false) => {
      if (track.points.length < 4 || isPublishing) return;
      if (!isAuthenticated) {
        notify('Sign in to publish circuits globally, or tap Save Draft to keep a copy.');
        onRequireAuth?.();
        return;
      }
      const finalName = (nameOverride ?? projectName).trim() || 'Untitled Circuit';
      setIsPublishing(true);
      try {
        const flatCurve = buildTrackCurve3D({ ...track, elevationScale: 0 });
        const sampleCount = 48;
        const controlPoints: Array<{ x: number; z: number }> = [];
        for (let i = 0; i < sampleCount; i++) {
          const p = flatCurve.getPointAt(i / sampleCount);
          controlPoints.push({
            x: Number(p.x.toFixed(2)),
            z: Number(p.z.toFixed(2)),
          });
        }

        const publishedProps: PublishedPlacedProp[] = propsList.map((p) => ({
          ...p,
          colliders: getCachedLocalColliders(p.assetId),
        }));

        const isUpdatingExisting = Boolean(editingTrackMeta && !forceNew);
        const endpoint = isUpdatingExisting
          ? `/api/tracks/${encodeURIComponent(editingTrackMeta!.id)}`
          : '/api/tracks';
        const method = isUpdatingExisting ? 'PUT' : 'POST';

        const res = await apiFetch(endpoint, {
          method,
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: finalName,
            author: authorName || 'Driver',
            theme: mapBiomeToTrackTheme(environment),
            roadWidth: Math.round(track.width),
            controlPoints,
            boostPads: resolveTrackBoostPads(track),
            obstacles: [],
            elevationScale: track.elevationScale,
            curbStyle: track.curbStyle,
            builderTrack: track,
            builderEnvironment: environment,
            placedProps: publishedProps,
          }),
        });
        const data = await res.json();
        if (res.status === 401) {
          onRequireAuth?.();
          throw new Error(data?.error || 'Please sign in before publishing tracks.');
        }
        if (!res.ok || !data?.track) {
          throw new Error(data?.error || 'Could not publish circuit.');
        }

        const savedTrack = data.track as TrackDefinition;
        savedBaselineRef.current = computeWorkspaceSignature({
          track,
          environment,
          props: propsList,
          projectName: finalName,
          freeBlendMode,
        });
        setHasUnsavedChanges(false);
        hasUnsavedChangesRef.current = false;
        setProjectName(finalName);
        setEditingTrackMeta({
          id: savedTrack.id,
          mapCode: savedTrack.mapCode ?? editingTrackMeta?.mapCode ?? 'CUSTOM',
          version: savedTrack.version ?? 1,
        });
        suppressAutosaveRef.current = true;
        clearTrackStudioAutosave();
        setShowProjectModal(false);
        notify(
          isUpdatingExisting
            ? `Updated "${finalName}" (${savedTrack.mapCode} · v${savedTrack.version ?? 1})`
            : `Published "${finalName}" (${savedTrack.mapCode})`,
        );
        if (isUpdatingExisting && onTrackUpdated) {
          onTrackUpdated(savedTrack);
        } else {
          onTrackPublished(savedTrack);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to publish circuit');
      } finally {
        setIsPublishing(false);
      }
    },
    [
      track,
      isPublishing,
      isAuthenticated,
      onRequireAuth,
      projectName,
      propsList,
      freeBlendMode,
      editingTrackMeta,
      authorName,
      environment,
      notify,
      onTrackPublished,
      onTrackUpdated,
    ],
  );

  const handleLoadProject = useCallback(
    (proj: SavedProject) => {
      savedBaselineRef.current = computeWorkspaceSignature({
        track: proj.track,
        environment: proj.environment,
        props: proj.props,
        projectName: proj.name,
        freeBlendMode: false,
      });
      setHasUnsavedChanges(false);
      hasUnsavedChangesRef.current = false;
      clearTrackStudioAutosave();
      setTrack(proj.track);
      setEnvironment(proj.environment);
      setPropsList(proj.props);
      setFreeBlendMode(false);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedPropId(null);
      setActiveProjectId(proj.id);
      setProjectName(proj.name);
      setEditingTrackMeta(
        proj.sourceTrackId && proj.mapCode
          ? { id: proj.sourceTrackId, mapCode: proj.mapCode, version: proj.version ?? 1 }
          : null,
      );
      setStage('edit');
      setShowProjectModal(false);
      notify(`Loaded "${proj.name}"`);
    },
    [notify],
  );

  const handleDeleteProject = useCallback(
    async (id: string) => {
      const target = savedProjects.find((p) => p.id === id);
      if (isAuthenticated) {
        try {
          await apiFetch(`/api/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' });
        } catch {
          // ignore network error; still remove locally
        }
      }
      const nextLocal = deleteLocalStudioDraft(id);
      setSavedProjects((prev) => {
        const remainingCloud = prev.filter((p) => p.id !== id);
        return remainingCloud.length > 0 ? remainingCloud : nextLocal;
      });
      const matchesCurrent =
        activeProjectId === id ||
        (target && projectName.trim().toLowerCase() === target.name.trim().toLowerCase());
      if (matchesCurrent) {
        savedBaselineRef.current = computeWorkspaceSignature({
          track: INITIAL_STUDIO_TRACK,
          environment: INITIAL_STUDIO_ENV,
          props: [],
          projectName: 'Grand Prix Circuit',
          freeBlendMode: false,
        });
        setHasUnsavedChanges(false);
        hasUnsavedChangesRef.current = false;
        clearTrackStudioAutosave();
        setActiveProjectId(undefined);
        setEditingTrackMeta(null);
        setTrack(INITIAL_STUDIO_TRACK);
        setEnvironment(INITIAL_STUDIO_ENV);
        setPropsList([]);
        setFreeBlendMode(false);
        setUndoStack([]);
        setRedoStack([]);
        setSelectedPropId(null);
        setProjectName('Grand Prix Circuit');
        setStage('draw');
      }
      notify('Deleted saved draft permanently');
    },
    [savedProjects, activeProjectId, projectName, isAuthenticated, notify],
  );

  // Global keyboard shortcuts for 3D Editor & Exit Modal Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showExitPrompt && e.key === 'Escape' && !isSavingOnExit) {
        setShowExitPrompt(false);
        return;
      }
      if (stage !== 'edit') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        setShowProjectModal(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'g':
          setTransformMode('translate');
          break;
        case 'r':
          setTransformMode('rotate');
          break;
        case 's':
          setTransformMode('scale');
          break;
        case 'h':
          setIsDockCollapsed((v) => !v);
          break;
        case 'escape':
          setPlacementAssetId(null);
          setIsPlacingBoost(false);
          setSelectedPropId(null);
          setShowEnvPanel(false);
          setShowBoostPanel(false);
          setIsTopMenuOpen(false);
          setIsLeftRailOpen(false);
          break;
        case 'delete':
        case 'backspace':
          if (selectedPropId) {
            e.preventDefault();
            handleDeleteProp(selectedPropId);
          }
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    stage,
    selectedPropId,
    showExitPrompt,
    isSavingOnExit,
    handleUndo,
    handleRedo,
    handleDeleteProp,
  ]);

  const selectedProp = propsList.find((p) => p.instanceId === selectedPropId) ?? null;

  const triggerCamera = (preset: CameraPreset) => {
    setActiveCamPreset(preset);
    viewportRef.current?.triggerCameraPreset(preset);
  };

  const viewButtons: { id: CameraPreset; label: string; title: string }[] = [
    { id: 'orbit', label: '3D', title: '3D Overview' },
    { id: 'top', label: 'Top', title: 'Top Map View' },
    { id: 'side', label: 'Side', title: 'Side Elevation View' },
    { id: 'front', label: 'Front', title: 'Front Elevation View' },
    selectedProp
      ? { id: 'focus', label: 'Focus', title: 'Focus Selected Object' }
      : { id: 'trackside', label: 'Track', title: 'Trackside Start View' },
  ];

  return (
    <div className="track-studio-root fixed inset-0 z-40 overflow-hidden bg-[#090A0E] select-none">
      {/* Full-Screen Workspace Canvas */}
      <main className="relative w-full h-full overflow-hidden">
        {stage === 'draw' ? (
          <DrawCanvas2D
            track={track}
            savedCount={savedProjects.length}
            customCount={catalog.filter((c) => c.isCustom).length}
            onImportAssets={handleImportCustomAssets}
            onOpenSaved={() => setShowProjectModal(true)}
            onChangeTrack={setTrack}
            onEnter3D={() => {
              setIsTopMenuOpen(false);
              handleEnter3D();
            }}
          />
        ) : (
          <>
            <Viewport3D
              ref={viewportRef}
              stage={stage}
              track={track}
              environment={environment}
              propsList={propsList}
              selectedPropId={selectedPropId}
              placementAssetId={placementAssetId}
              isPlacingBoost={isPlacingBoost}
              transformMode={transformMode}
              transformSpace={transformSpace}
              freeBlendMode={freeBlendMode}
              onSelectProp={setSelectedPropId}
              onPlaceAssetAt={handlePlaceAssetAt}
              onPlaceBoostAt={handlePlaceBoostAt}
              onCommitPropTransform={handleCommitPropTransform}
              onTelemetryUpdate={setTelemetry}
              onExitDrive={() => setStage('edit')}
            />

            {/* Left Vertical Collapsible Rail: Undo / Redo & Camera Views */}
            {stage === 'edit' && !showEnvPanel && (
              !isLeftRailOpen ? (
                <button
                  type="button"
                  onClick={() => setIsLeftRailOpen(true)}
                  className="fixed left-0 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-1.5 rounded-r-xl border border-l-0 border-orange-500/35 bg-[#12141A]/94 px-1.5 py-2.5 text-slate-200 hover:text-white shadow-lg transition-colors"
                  title="Open Undo / Redo & Camera Views"
                  aria-label="Open Undo, Redo and Camera Views"
                >
                  <ChevronRight className="w-3.5 h-3.5 text-orange-400" />
                  <Camera className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <Undo2 className="w-3 h-3 text-slate-400" />
                </button>
              ) : (
                <aside className="fixed left-1.5 top-1/2 -translate-y-1/2 z-30 w-10 rounded-xl glass-panel p-1 flex flex-col items-center gap-0.5 max-h-[calc(100dvh-20px)] overflow-y-auto no-scrollbar">
                  <button
                    type="button"
                    onClick={() => setIsLeftRailOpen(false)}
                    className="w-full rounded-lg py-0.5 text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center"
                    title="Collapse Left Tools"
                    aria-label="Collapse Left Tools"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={handleUndo}
                    disabled={undoStack.length === 0}
                    className="w-8 h-7 rounded-lg glass-btn text-slate-200 disabled:opacity-30 disabled:pointer-events-none flex items-center justify-center"
                    title="Undo (Ctrl+Z)"
                    aria-label="Undo"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={handleRedo}
                    disabled={redoStack.length === 0}
                    className="w-8 h-7 rounded-lg glass-btn text-slate-200 disabled:opacity-30 disabled:pointer-events-none flex items-center justify-center"
                    title="Redo (Ctrl+Y)"
                    aria-label="Redo"
                  >
                    <Redo2 className="w-3.5 h-3.5" />
                  </button>

                  <div className="w-6 h-px bg-orange-500/25 my-0.5" />

                  {viewButtons.map((v) => {
                    const active = activeCamPreset === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => triggerCamera(v.id)}
                        className={`w-8 py-1 rounded-lg text-[9px] font-semibold flex flex-col items-center justify-center transition-colors ${
                          active
                            ? 'glass-btn-active'
                            : 'glass-btn text-slate-200'
                        }`}
                        title={v.title}
                      >
                        {v.label}
                      </button>
                    );
                  })}
                </aside>
              )
            )}

            {/* Quick Placement Cancel Chip */}
            {stage === 'edit' && (placementAssetId || isPlacingBoost) && (
              <button
                type="button"
                onClick={() => {
                  setPlacementAssetId(null);
                  setIsPlacingBoost(false);
                }}
                className="fixed top-2 right-2 z-30 inline-flex items-center gap-1 rounded-xl glass-btn-active px-2.5 py-1.5 text-[11px] font-semibold min-h-[34px] shadow-lg"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            )}

            {/* Bottom GLB Asset Tray & Contextual Object Transform Controls */}
            {stage === 'edit' && !showEnvPanel && (
              <BottomAssetDock
                catalog={catalog}
                isLoadingCatalog={isLoadingCatalog}
                isCollapsed={isDockCollapsed}
                onToggleCollapse={() => setIsDockCollapsed((v) => !v)}
                activePlacementAssetId={placementAssetId}
                onSelectPlacementAsset={(id) => {
                  if (id) setIsPlacingBoost(false);
                  setPlacementAssetId(id);
                }}
                onQuickPlaceCenter={handleQuickPlaceCenter}
                onRequestThumbnail={handleRequestThumbnail}
                onRefreshCatalog={handleRefreshCatalog}
                onDeleteCustomAsset={handleDeleteCustomAsset}
                freeBlendMode={freeBlendMode}
                onToggleFreeBlendMode={() => {
                  setFreeBlendMode((prev) => {
                    const next = !prev;
                    notify(
                      next
                        ? 'Free Blend ON: overlap & sink scenery freely (Drive physics stays solid)'
                        : 'Solid Snap ON: props enforce surface & non-overlapping spacing',
                    );
                    return next;
                  });
                }}
                selectedProp={selectedProp}
                transformMode={transformMode}
                transformSpace={transformSpace}
                onChangeTransformMode={setTransformMode}
                onChangeTransformSpace={setTransformSpace}
                onUpdateProp={handleCommitPropTransform}
                onDuplicateProp={handleDuplicateProp}
                onDeleteProp={handleDeleteProp}
                onDeselectProp={() => setSelectedPropId(null)}
                boostCount={resolveTrackBoostPads(track).length}
                isBoostPanelOpen={showBoostPanel}
                isPlacingBoost={isPlacingBoost}
                onToggleBoostPanel={() => {
                  setShowBoostPanel((v) => !v);
                  setShowEnvPanel(false);
                  setIsTopMenuOpen(false);
                  setIsLeftRailOpen(false);
                }}
              />
            )}

            {/* Compact Floating Boost Pads Drawer */}
            {stage === 'edit' && showBoostPanel && !showEnvPanel && (
              <aside
                data-testid="studio-boost-panel"
                className="fixed left-1.5 sm:left-2.5 top-10 bottom-12 sm:bottom-14 z-30 w-[228px] sm:w-[260px] max-h-[min(340px,calc(100dvh-96px))] my-auto rounded-2xl glass-panel flex flex-col overflow-hidden"
              >
                <div className="flex items-center justify-between px-3 py-2 border-b border-orange-500/25 shrink-0">
                  <span className="font-display text-xs sm:text-sm font-bold text-white">
                    Turbo <span className="text-[#38BDF8]">Boosts</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowBoostPanel(false);
                      setIsPlacingBoost(false);
                    }}
                    className="rounded-lg p-1 text-slate-400 hover:text-white hover:bg-white/10 min-h-[28px] min-w-[28px] flex items-center justify-center"
                    aria-label="Close boost pads panel"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-2.5">
                  <BoostPadsEditor
                    track={track}
                    onChangeTrack={setTrack}
                    isPlacingBoost={isPlacingBoost}
                    onToggleTapPlace={() => {
                      setPlacementAssetId(null);
                      setSelectedPropId(null);
                      setIsPlacingBoost((v) => !v);
                    }}
                  />
                </div>
              </aside>
            )}

            {/* Left Scrollable Lighting & Track Studio Drawer */}
            {stage === 'edit' && showEnvPanel && (
              <EnvironmentPanel
                environment={environment}
                track={track}
                catalog={catalog}
                isPlacingBoost={isPlacingBoost}
                onToggleTapPlaceBoost={() => {
                  setPlacementAssetId(null);
                  setSelectedPropId(null);
                  setIsPlacingBoost((v) => !v);
                }}
                onChangeEnvironment={setEnvironment}
                onChangeTrack={setTrack}
                onConvertMountainsToProps={handleConvertMountainsToProps}
                onClose={() => setShowEnvPanel(false)}
              />
            )}
          </>
        )}

        {/* Persistent Top-Left Back Button + Brand Corner (Draw Stage) */}
        {stage === 'draw' && (
          <div className="fixed top-1.5 left-1.5 sm:top-2 sm:left-2.5 z-30 flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleRequestExitStudio}
              className="inline-flex items-center gap-1 rounded-xl glass-panel-2d px-2 py-1 text-[11px] font-semibold text-slate-100 hover:border-orange-500/70 min-h-[28px] whitespace-nowrap"
              title="Back to Turbo Drifter"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-orange-400" />
              <span>Back</span>
            </button>
            <div className="pointer-events-none inline-flex items-center gap-1.5 rounded-xl glass-panel-2d px-2 py-1 min-h-[28px]">
              <span className="flex items-center gap-0.5 shrink-0" aria-hidden="true">
                <span className="block w-2 h-1 -skew-x-[24deg] bg-[#FF3B2F] rounded-[1px]" />
                <span className="block w-2 h-1 -skew-x-[24deg] bg-[#1EA7FF] rounded-[1px]" />
                <span className="block w-1 h-1 -skew-x-[24deg] bg-slate-100 rounded-[1px]" />
              </span>
              <span className="hidden min-[430px]:inline font-display text-xs sm:text-sm font-bold tracking-tight whitespace-nowrap">
                <span className="text-white">Turbo</span>{' '}
                <span className="text-[#FF3B2F]">Drifter</span>
              </span>
            </div>
            {studioPreloadProgress && (
              <div className="pointer-events-none hidden sm:inline-flex items-center gap-1.5 rounded-xl glass-panel-2d px-2 py-1 text-[10.5px] font-medium text-slate-300 min-h-[28px] whitespace-nowrap">
                <span className="w-1.5 h-1.5 rounded-full bg-orange-400 animate-pulse" />
                <span>
                  Caching 3D Assets ({studioPreloadProgress.loaded}/{studioPreloadProgress.total})
                </span>
              </div>
            )}
          </div>
        )}

        {/* Persistent Top-Left Back + Pull-Down Studio Handle & Menu (Edit Stage) */}
        {stage === 'edit' && (
          !isTopMenuOpen ? (
            <div className="fixed top-0 left-2 z-30 flex items-stretch gap-1">
              <button
                type="button"
                onClick={handleRequestExitStudio}
                className="inline-flex items-center gap-1 rounded-b-xl border border-t-0 border-orange-500/35 bg-[#12141A]/94 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:text-white shadow-lg transition-colors whitespace-nowrap"
                title="Back to Turbo Drifter"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-orange-400" />
                <span>Back</span>
              </button>
              <button
                type="button"
                onClick={() => setIsTopMenuOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-b-xl border border-t-0 border-orange-500/35 bg-[#12141A]/94 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:text-white shadow-lg transition-colors whitespace-nowrap"
                title="Open Studio Menu"
              >
                <span className="flex items-center gap-0.5 shrink-0" aria-hidden="true">
                  <span className="block w-2 h-1 -skew-x-[24deg] bg-[#FF3B2F] rounded-[1px]" />
                  <span className="block w-2 h-1 -skew-x-[24deg] bg-[#1EA7FF] rounded-[1px]" />
                  <span className="block w-1 h-1 -skew-x-[24deg] bg-slate-100 rounded-[1px]" />
                </span>
                <span className="font-display font-bold tracking-tight">
                  <span className="text-white">Turbo</span>{' '}
                  <span className="text-[#FF3B2F]">Drifter</span>
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-orange-400" />
              </button>
            </div>
          ) : (
            <header className="fixed top-1.5 left-1.5 sm:left-2.5 z-40 max-w-[calc(100vw-12px)] rounded-2xl glass-panel px-1.5 sm:px-2 py-1 flex flex-wrap sm:flex-nowrap items-center gap-1 sm:gap-1.5">
              <button
                type="button"
                onClick={handleRequestExitStudio}
                className="inline-flex items-center justify-center gap-1 rounded-xl glass-btn px-2 py-1 text-[11px] font-semibold text-slate-100 min-h-[30px] whitespace-nowrap shrink-0"
                title="Back to Turbo Drifter"
              >
                <ArrowLeft className="w-3 h-3 text-orange-400" />
                <span>Back</span>
              </button>

              <div className="hidden sm:flex items-center gap-1.5 px-1.5 border-l border-r border-orange-500/25 shrink-0">
                <div className="flex items-center gap-0.5" aria-hidden="true">
                  <span className="block w-2 h-1 -skew-x-[24deg] bg-[#FF3B2F] rounded-[1px]" />
                  <span className="block w-2 h-1 -skew-x-[24deg] bg-[#1EA7FF] rounded-[1px]" />
                  <span className="block w-1 h-1 -skew-x-[24deg] bg-slate-100 rounded-[1px]" />
                </div>
                <span className="font-display text-xs font-bold tracking-tight whitespace-nowrap">
                  <span className="text-white">Turbo</span>{' '}
                  <span className="text-[#FF3B2F]">Drifter</span>
                </span>
              </div>

              <button
                type="button"
                onClick={() => {
                  setIsTopMenuOpen(false);
                  setShowEnvPanel(false);
                  setShowBoostPanel(false);
                  setIsPlacingBoost(false);
                  setSelectedPropId(null);
                  setPlacementAssetId(null);
                  setStage('draw');
                }}
                className="inline-flex items-center justify-center gap-1 rounded-xl glass-btn px-2 py-1 text-[11px] font-medium text-slate-100 min-h-[30px] whitespace-nowrap shrink-0"
                title="Redraw 2D Circuit"
              >
                <Pencil className="w-3 h-3 text-orange-400" />
                <span>Redraw</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowEnvPanel((v) => !v);
                  setShowBoostPanel(false);
                  setIsTopMenuOpen(false);
                  setIsLeftRailOpen(false);
                }}
                className={`inline-flex items-center justify-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium min-h-[30px] whitespace-nowrap shrink-0 ${
                  showEnvPanel ? 'glass-btn-active' : 'glass-btn text-slate-100'
                }`}
                title="Open Left Scrollable Lighting & Track Panel"
              >
                <Sliders className="w-3 h-3 text-[#38BDF8]" />
                <span>Lighting</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowBoostPanel((v) => !v);
                  setShowEnvPanel(false);
                  setIsTopMenuOpen(false);
                  setIsLeftRailOpen(false);
                }}
                className={`inline-flex items-center justify-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium min-h-[30px] whitespace-nowrap shrink-0 ${
                  showBoostPanel || isPlacingBoost ? 'glass-btn-active' : 'glass-btn text-slate-100'
                }`}
                title="Add, move or place Boost Pads"
              >
                <Zap className="w-3 h-3 text-[#38BDF8]" />
                <span>Boost {resolveTrackBoostPads(track).length}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsTopMenuOpen(false);
                  setShowProjectModal(true);
                }}
                className="inline-flex items-center justify-center gap-1 rounded-xl glass-btn px-2 py-1 text-[11px] font-medium text-slate-100 min-h-[30px] whitespace-nowrap shrink-0"
                title="Save, Load & Publish Tracks (Ctrl+S)"
              >
                <Save className="w-3 h-3 text-orange-400" />
                <span>Save</span>
              </button>

              <button
                type="button"
                disabled={isPublishing || track.points.length < 4}
                onClick={() => {
                  setIsTopMenuOpen(false);
                  setShowProjectModal(true);
                }}
                className="inline-flex items-center justify-center gap-1 rounded-xl glass-btn px-2 py-1 text-[11px] font-medium text-slate-100 disabled:opacity-40 disabled:pointer-events-none min-h-[30px] whitespace-nowrap shrink-0"
                title="Publish Track to Turbo Drifter Races"
              >
                <Globe className="w-3 h-3 text-[#38BDF8]" />
                <span>{editingTrackMeta ? 'Republish' : 'Publish'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsTopMenuOpen(false);
                  setShowEnvPanel(false);
                  setShowBoostPanel(false);
                  setIsPlacingBoost(false);
                  setSelectedPropId(null);
                  setPlacementAssetId(null);
                  setStage('drive');
                }}
                className="inline-flex items-center gap-1 rounded-xl cta-motorsport px-2.5 py-1 text-[11px] font-bold active:scale-[0.98] min-h-[30px] whitespace-nowrap shrink-0"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>Drive</span>
              </button>

              <button
                type="button"
                onClick={() => setIsTopMenuOpen(false)}
                className="rounded-xl p-1 text-slate-400 hover:text-white hover:bg-white/10 min-h-[28px] min-w-[28px] flex items-center justify-center shrink-0"
                title="Collapse Header"
                aria-label="Collapse Header"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            </header>
          )
        )}

        {/* Drive Mode Persistent Back + Compact Top-Left Telemetry Strip + Corner Circuit Minimap */}
        {stage === 'drive' && (
          <>
            <div className="pointer-events-none fixed top-1.5 left-1.5 sm:top-3 sm:left-3 short-landscape:top-1.5 short-landscape:left-2 z-20 flex items-center gap-1 sm:gap-2 max-w-[calc(100vw-180px)] sm:max-w-[calc(100vw-230px)]">
              <button
                type="button"
                onClick={handleRequestExitStudio}
                className="pointer-events-auto inline-flex items-center gap-1 rounded-xl glass-panel px-1.5 sm:px-2.5 py-1 sm:py-1.5 text-[10.5px] sm:text-xs font-semibold text-slate-100 hover:border-orange-500/70 min-h-[30px] sm:min-h-[36px] short-landscape:min-h-[30px] short-landscape:py-1 shrink-0 whitespace-nowrap"
                title="Back to Turbo Drifter"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-orange-400" />
                <span>Back</span>
              </button>
              <div className="flex items-center gap-1 sm:gap-3 rounded-xl glass-panel px-1.5 sm:px-3.5 py-1 sm:py-1.5 short-landscape:py-1 text-[10.5px] sm:text-xs min-h-[30px] sm:min-h-[36px] short-landscape:min-h-[30px] min-w-0 overflow-hidden">
                <div className="flex items-baseline gap-0.5 sm:gap-1 shrink-0">
                  <span className="font-display text-xs sm:text-base font-bold font-mono-num text-orange-400">
                    {telemetry.speedKmh}
                  </span>
                  <span className="text-[9px] sm:text-[10px] text-slate-400">km/h</span>
                </div>
                <span className="text-orange-500/40 shrink-0" aria-hidden="true">·</span>
                <div className="shrink-0">
                  <span className="text-slate-400">L</span>
                  <span className="font-mono-num font-semibold text-white">
                    {telemetry.lap}
                  </span>
                </div>
                <span className="text-orange-500/40 shrink-0" aria-hidden="true">·</span>
                <div className="font-mono-num font-semibold text-slate-100 truncate">
                  {formatLapTime(telemetry.currentLapMs)}
                </div>
                {telemetry.bestLapMs !== null && (
                  <>
                    <span className="hidden sm:inline text-orange-500/40 shrink-0" aria-hidden="true">·</span>
                    <div className="hidden sm:block text-[#38BDF8] font-mono-num shrink-0">
                      Best {formatLapTime(telemetry.bestLapMs)}
                    </div>
                  </>
                )}
                {telemetry.boostActive && (
                  <>
                    <span className="text-orange-500/40 shrink-0" aria-hidden="true">·</span>
                    <div className="inline-flex items-center gap-0.5 font-display text-[10px] sm:text-xs font-bold text-[#38BDF8] shrink-0">
                      <Zap className="w-3 h-3 fill-current" />
                      <span>BOOST</span>
                    </div>
                  </>
                )}
              </div>
            </div>
            <DriveMinimap track={track} telemetry={telemetry} />
          </>
        )}

        {/* Static Notification Toast */}
        {toast && (
          <div className="pointer-events-none fixed top-11 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-24px)] sm:max-w-md rounded-xl glass-panel px-3.5 py-2 text-center text-xs font-medium text-slate-100">
            {toast}
          </div>
        )}
      </main>

      {/* Save / Load / Publish Modal */}
      {showProjectModal && (
        <ProjectModal
          projects={savedProjects}
          currentName={projectName}
          canSaveCurrent={track.points.length >= 4}
          canPublish={Boolean(isAuthenticated)}
          isPublishing={isPublishing}
          editingTrackMeta={editingTrackMeta}
          onSaveProject={handleSaveProject}
          onPublishProject={(name) => handlePublishTrack(name, false)}
          onPublishAsNew={(name) => handlePublishTrack(name, true)}
          onRequireAuth={() => {
            onRequireAuth?.();
          }}
          onLoadProject={handleLoadProject}
          onDeleteProject={handleDeleteProject}
          onClose={() => setShowProjectModal(false)}
        />
      )}

      {/* Final Map Exit Confirmation Modal (Save / Unsave / Cancel) */}
      {showExitPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-exit-prompt-title"
          data-testid="studio-exit-prompt"
        >
          <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto thin-scrollbar rounded-2xl glass-panel-2d p-3.5 sm:p-5">
            <div className="flex items-center justify-between pb-2.5 border-b border-orange-500/25">
              <h2
                id="studio-exit-prompt-title"
                className="font-display text-sm sm:text-base font-bold text-white"
              >
                Save Final <span className="text-[#FF3B2F]">Map</span>?
              </h2>
              <button
                type="button"
                onClick={() => setShowExitPrompt(false)}
                disabled={isSavingOnExit}
                className="rounded-lg p-1.5 text-slate-400 hover:text-white hover:bg-white/10 min-h-[34px] min-w-[34px] flex items-center justify-center disabled:opacity-40"
                aria-label="Cancel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="mt-2.5 text-xs text-slate-300 leading-relaxed">
              Your edits, sliders, and timer progress are autosaved while working. Save this final
              map as a draft, discard it with Unsave, or Cancel to keep editing.
            </p>

            <form onSubmit={handleSaveAndExit} className="mt-3 space-y-3">
              <div>
                <label
                  htmlFor="studio-exit-map-name"
                  className="block text-[11px] font-medium text-slate-400 mb-1"
                >
                  Circuit Name
                </label>
                <input
                  id="studio-exit-map-name"
                  type="text"
                  value={exitNameInput}
                  onChange={(e) => setExitNameInput(e.target.value)}
                  placeholder="Enter circuit name..."
                  disabled={track.points.length < 4 || isSavingOnExit}
                  className="w-full rounded-xl border border-orange-500/30 bg-[#090A0E] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-orange-500 outline-none min-h-[38px] disabled:opacity-50"
                />
                {track.points.length < 4 && (
                  <p className="mt-1 text-[11px] text-amber-300">
                    Draw a closed track (4+ points) to save this map as a draft.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 min-[380px]:grid-cols-3 gap-2 pt-1">
                <button
                  type="submit"
                  data-testid="btn-studio-exit-save"
                  disabled={track.points.length < 4 || isSavingOnExit}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl cta-motorsport px-3 py-2 text-xs font-bold disabled:opacity-40 disabled:pointer-events-none min-h-[40px]"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isSavingOnExit ? 'Saving...' : 'Save'}</span>
                </button>

                <button
                  type="button"
                  data-testid="btn-studio-exit-unsave"
                  disabled={isSavingOnExit}
                  onClick={handleUnsaveAndExit}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#FF3B2F]/45 bg-[#FF3B2F]/12 px-3 py-2 text-xs font-bold text-red-200 hover:bg-[#FF3B2F]/22 disabled:opacity-40 min-h-[40px]"
                >
                  <Trash2 className="w-3.5 h-3.5 text-[#FF3B2F]" />
                  <span>Unsave</span>
                </button>

                <button
                  type="button"
                  data-testid="btn-studio-exit-cancel"
                  disabled={isSavingOnExit}
                  onClick={() => setShowExitPrompt(false)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl glass-btn px-3 py-2 text-xs font-semibold text-slate-200 hover:text-white disabled:opacity-40 min-h-[40px]"
                >
                  <span>Cancel</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
