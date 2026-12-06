import type {
  AppStage,
  EnvironmentConfig,
  PlacedProp,
  SavedProject,
  TrackConfig,
} from '../types/track';

export const STUDIO_PROJECTS_STORAGE_KEY = 'apexforge_3d_projects_v1';
export const STUDIO_AUTOSAVE_KEY = 'turbo_drifter_autosave_v1';

export const INITIAL_STUDIO_TRACK: TrackConfig = {
  points: [],
  width: 14,
  curbStyle: 'red-white',
  elevationScale: 2.5,
  worldScale: 110,
  closed: true,
  boostPads: [0.16, 0.52, 0.82],
};

export const INITIAL_STUDIO_ENV: EnvironmentConfig = {
  lightingPreset: 'day',
  biome: 'alpine',
  sunAzimuth: 42,
  sunElevation: 52,
  exposure: 1.1,
  fogDensity: 0.0008,
  ambientBoost: 1.0,
  floodlightsOn: false,
  showMountains: true,
  mountainAssetId: 'proj_env_rocks_peak_cliff_mountain_rock',
  mountainScale: 1.0,
  mountainDistance: 385,
};

export interface AutoSavedWorkspace {
  version: 1;
  updatedAt: number;
  stage: AppStage;
  projectName: string;
  track: TrackConfig;
  environment: EnvironmentConfig;
  props: PlacedProp[];
  freeBlendMode: boolean;
  sourceProjectId?: string;
  sourceTrackId?: string;
  sourceMapCode?: string;
  sourceVersion?: number;
}

export interface InitialWorkspace extends AutoSavedWorkspace {
  restored: boolean;
}

export function loadLocalStudioDrafts(): SavedProject[] {
  try {
    const raw = localStorage.getItem(STUDIO_PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedProject[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalStudioDrafts(projects: SavedProject[]): void {
  try {
    localStorage.setItem(STUDIO_PROJECTS_STORAGE_KEY, JSON.stringify(projects));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearTrackStudioAutosave(matcher?: {
  trackId?: string;
  projectId?: string;
  name?: string;
}): void {
  try {
    if (!matcher) {
      localStorage.removeItem(STUDIO_AUTOSAVE_KEY);
      return;
    }
    const raw = localStorage.getItem(STUDIO_AUTOSAVE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<AutoSavedWorkspace> | null;
    if (!parsed || typeof parsed !== 'object') {
      localStorage.removeItem(STUDIO_AUTOSAVE_KEY);
      return;
    }
    const matchesTrack = Boolean(matcher.trackId && parsed.sourceTrackId === matcher.trackId);
    const matchesProject = Boolean(matcher.projectId && parsed.sourceProjectId === matcher.projectId);
    const matchesName = Boolean(
      matcher.name &&
        typeof parsed.projectName === 'string' &&
        parsed.projectName.trim().toLowerCase() === matcher.name.trim().toLowerCase(),
    );
    if (matchesTrack || matchesProject || matchesName) {
      localStorage.removeItem(STUDIO_AUTOSAVE_KEY);
    }
  } catch {
    try {
      localStorage.removeItem(STUDIO_AUTOSAVE_KEY);
    } catch {
      // Ignore
    }
  }
}

export function deleteLocalStudioDraft(projectId: string): SavedProject[] {
  const existing = loadLocalStudioDrafts();
  const target = existing.find((p) => p.id === projectId);
  const next = existing.filter((p) => p.id !== projectId);
  saveLocalStudioDrafts(next);
  clearTrackStudioAutosave({
    projectId,
    trackId: target?.sourceTrackId,
    name: target?.name,
  });
  return next;
}

export function unlinkPublishedTrackFromDrafts(trackId: string): void {
  clearTrackStudioAutosave({ trackId });
  const existing = loadLocalStudioDrafts();
  let changed = false;
  const next = existing.map((proj) => {
    if (proj.sourceTrackId !== trackId) return proj;
    changed = true;
    const { sourceTrackId: _st, mapCode: _mc, version: _v, ...rest } = proj;
    return rest;
  });
  if (changed) {
    saveLocalStudioDrafts(next);
  }
}

export function createFreshStudioWorkspace(): InitialWorkspace {
  return {
    version: 1,
    updatedAt: 0,
    stage: 'draw',
    projectName: 'Grand Prix Circuit',
    track: INITIAL_STUDIO_TRACK,
    environment: INITIAL_STUDIO_ENV,
    props: [],
    freeBlendMode: false,
    restored: false,
  };
}

function hasWorkspaceChangesFromFresh(parsed: Partial<AutoSavedWorkspace>): boolean {
  if ((parsed.track?.points?.length ?? 0) >= 4) return true;
  if ((parsed.props?.length ?? 0) > 0) return true;
  if (parsed.stage && parsed.stage !== 'draw') return true;
  if (parsed.freeBlendMode) return true;
  if (
    typeof parsed.projectName === 'string' &&
    parsed.projectName.trim() !== '' &&
    parsed.projectName !== 'Grand Prix Circuit'
  ) {
    return true;
  }
  const mergedTrack = { ...INITIAL_STUDIO_TRACK, ...(parsed.track ?? {}) };
  const initialBoosts = JSON.stringify(INITIAL_STUDIO_TRACK.boostPads ?? []);
  const parsedBoosts = JSON.stringify(mergedTrack.boostPads ?? INITIAL_STUDIO_TRACK.boostPads ?? []);
  if (
    mergedTrack.width !== INITIAL_STUDIO_TRACK.width ||
    mergedTrack.curbStyle !== INITIAL_STUDIO_TRACK.curbStyle ||
    mergedTrack.elevationScale !== INITIAL_STUDIO_TRACK.elevationScale ||
    mergedTrack.worldScale !== INITIAL_STUDIO_TRACK.worldScale ||
    parsedBoosts !== initialBoosts
  ) {
    return true;
  }
  const mergedEnv = { ...INITIAL_STUDIO_ENV, ...(parsed.environment ?? {}) };
  return (
    mergedEnv.lightingPreset !== INITIAL_STUDIO_ENV.lightingPreset ||
    mergedEnv.biome !== INITIAL_STUDIO_ENV.biome ||
    mergedEnv.sunAzimuth !== INITIAL_STUDIO_ENV.sunAzimuth ||
    mergedEnv.sunElevation !== INITIAL_STUDIO_ENV.sunElevation ||
    mergedEnv.exposure !== INITIAL_STUDIO_ENV.exposure ||
    mergedEnv.fogDensity !== INITIAL_STUDIO_ENV.fogDensity ||
    mergedEnv.ambientBoost !== INITIAL_STUDIO_ENV.ambientBoost ||
    mergedEnv.floodlightsOn !== INITIAL_STUDIO_ENV.floodlightsOn ||
    mergedEnv.showMountains !== INITIAL_STUDIO_ENV.showMountains ||
    mergedEnv.mountainAssetId !== INITIAL_STUDIO_ENV.mountainAssetId ||
    mergedEnv.mountainScale !== INITIAL_STUDIO_ENV.mountainScale ||
    mergedEnv.mountainDistance !== INITIAL_STUDIO_ENV.mountainDistance
  );
}

export function loadAutoSavedWorkspace(expectedTrackId?: string): InitialWorkspace {
  try {
    const raw = localStorage.getItem(STUDIO_AUTOSAVE_KEY);
    if (!raw) return createFreshStudioWorkspace();
    const parsed = JSON.parse(raw) as Partial<AutoSavedWorkspace> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      return createFreshStudioWorkspace();
    }
    if (expectedTrackId && parsed.sourceTrackId !== expectedTrackId) {
      return createFreshStudioWorkspace();
    }
    if (!hasWorkspaceChangesFromFresh(parsed)) {
      return createFreshStudioWorkspace();
    }
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      stage:
        parsed.stage === 'edit' || parsed.stage === 'drive' || parsed.stage === 'draw'
          ? parsed.stage === 'drive'
            ? 'edit'
            : parsed.stage
          : 'draw',
      projectName:
        typeof parsed.projectName === 'string' && parsed.projectName.trim()
          ? parsed.projectName
          : 'Grand Prix Circuit',
      track: {
        ...INITIAL_STUDIO_TRACK,
        ...(parsed.track ?? {}),
        points: Array.isArray(parsed.track?.points) ? parsed.track.points : [],
      },
      environment: {
        ...INITIAL_STUDIO_ENV,
        ...(parsed.environment ?? {}),
      },
      props: Array.isArray(parsed.props) ? parsed.props : [],
      freeBlendMode: Boolean(parsed.freeBlendMode),
      sourceProjectId:
        typeof parsed.sourceProjectId === 'string' ? parsed.sourceProjectId : undefined,
      sourceTrackId: typeof parsed.sourceTrackId === 'string' ? parsed.sourceTrackId : undefined,
      sourceMapCode: typeof parsed.sourceMapCode === 'string' ? parsed.sourceMapCode : undefined,
      sourceVersion: typeof parsed.sourceVersion === 'number' ? parsed.sourceVersion : undefined,
      restored: true,
    };
  } catch {
    return createFreshStudioWorkspace();
  }
}

export function persistAutoSavedWorkspace(
  workspace: Omit<AutoSavedWorkspace, 'version' | 'updatedAt'>,
): void {
  try {
    const payload: AutoSavedWorkspace = {
      version: 1,
      updatedAt: Date.now(),
      ...workspace,
    };
    localStorage.setItem(STUDIO_AUTOSAVE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

