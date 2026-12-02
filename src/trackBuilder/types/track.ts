import type {
  BuilderBiomePreset,
  BuilderEnvironmentConfig,
  BuilderLightingPreset,
  BuilderPoint2D,
  BuilderTrackConfig,
  CurbStyle,
  PublishedPlacedProp,
} from '../../shared/types';

export type AppStage = 'draw' | 'edit' | 'drive';
export type TransformMode = 'translate' | 'rotate' | 'scale';
export type TransformSpace = 'world' | 'local';
export type { CurbStyle };
export type BiomePreset = BuilderBiomePreset;
export type LightingPreset = BuilderLightingPreset;
export type CameraPreset = 'orbit' | 'top' | 'side' | 'front' | 'trackside' | 'focus';
export type AssetCategory =
  | 'all'
  | 'structures'
  | 'safety'
  | 'lighting'
  | 'scenery'
  | 'vehicles'
  | 'custom';

export type Point2D = BuilderPoint2D;
export type TrackConfig = BuilderTrackConfig;
export type EnvironmentConfig = BuilderEnvironmentConfig;

export interface GLBAssetCatalogItem {
  id: string;
  name: string;
  category: Exclude<AssetCategory, 'all'>;
  description: string;
  fileName: string;
  glbBuffer?: ArrayBuffer;
  glbUrl: string;
  optimizedUrl?: string;
  cdnUrl?: string;
  thumbnailUrl: string;
  defaultScale: number;
  footprintRadius: number;
  source?: 'blueprint' | 'project' | 'custom';
  compressed?: boolean;
  sourceBytes?: number;
  optimizedBytes?: number;
  isCustom?: boolean;
}

export interface PlacedProp extends Omit<PublishedPlacedProp, 'colliders'> {
  snapToGround?: boolean;
}

export interface TrackMetrics {
  lengthMeters: number;
  cornerCount: number;
  widthMeters: number;
  elevationGainMeters: number;
}

export interface DriveTelemetry {
  speedKmh: number;
  lap: number;
  currentLapMs: number;
  bestLapMs: number | null;
  onTrack: boolean;
  boostActive?: boolean;
  cameraMode: 'chase' | 'hood';
  playerX: number;
  playerZ: number;
  playerYaw: number;
}

export interface SavedProject {
  id: string;
  name: string;
  createdAt?: number;
  updatedAt: number;
  track: TrackConfig;
  environment: EnvironmentConfig;
  props: PlacedProp[];
  sourceTrackId?: string;
  mapCode?: string;
  version?: number;
}

