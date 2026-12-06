export type ChassisId = 'coupe' | 'bruiser' | 'wedge';
export type WingId = 'none' | 'ducktail' | 'gt_wing' | 'twin_fin';
export type WheelId = 'alloy_5' | 'aero_disc' | 'deep_dish';
export type PaintFinish = 'metallic' | 'matte';

export interface VehicleStats {
  speed: number;    // 1..10
  accel: number;    // 1..10
  handling: number; // 1..10
  ram: number;      // 1..10
}

export interface VehicleConfig {
  modelId?: string;
  chassis: ChassisId;
  wing: WingId;
  wheels: WheelId;
  primaryColor: string;
  accentColor: string;
  finish: PaintFinish;
  stats: VehicleStats;
}

export type TrackTheme = 'alpine' | 'sunset' | 'midnight' | 'coastal' | 'sakura';
export type OpenWorldZoneId = TrackTheme | 'highway';
export type RoomMode = 'circuit' | 'open_world';
export type WeatherPreset =
  | 'sunny'
  | 'cloudy'
  | 'rainy'
  | 'storm'
  | 'sunset'
  | 'night'
  | 'foggy'
  | 'snowy';

export type CurbStyle = 'red-white' | 'blue-white' | 'yellow-black' | 'none';
export type BuilderLightingPreset = 'day' | 'sunset' | 'night' | 'overcast' | 'studio';
export type BuilderBiomePreset =
  | TrackTheme
  | 'gp-turf'
  | 'desert-canyon'
  | 'night-tarmac'
  | 'studio-concrete';

export interface LocalOBB {
  offsetX: number;
  offsetZ: number;
  halfW: number;
  halfD: number;
  minY: number;
  maxY: number;
}

export interface WorldOBB {
  instanceId: string;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  cosY: number;
  sinY: number;
  minY: number;
  maxY: number;
}

export interface PublishedPlacedProp {
  instanceId: string;
  assetId: string;
  name: string;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  allowOverlap?: boolean;
  allowSink?: boolean;
  solidPhysics?: boolean;
  colliders?: LocalOBB[];
}

export interface BuilderPoint2D {
  x: number;
  y: number;
}

export interface BuilderTrackConfig {
  points: BuilderPoint2D[];
  width: number;
  curbStyle: CurbStyle;
  elevationScale: number;
  worldScale: number;
  closed: boolean;
  boostPads?: number[];
}

export interface BuilderEnvironmentConfig {
  lightingPreset: BuilderLightingPreset;
  biome: BuilderBiomePreset;
  sunAzimuth: number;
  sunElevation: number;
  exposure: number;
  fogDensity: number;
  ambientBoost: number;
  floodlightsOn: boolean;
  showMountains?: boolean;
  mountainAssetId?: string | null;
  mountainScale?: number;
  mountainDistance?: number;
}

export type ObstacleKind = 'barricade' | 'tire_stack' | 'cone_cluster';

export interface ObstacleSpec {
  id: string;
  t: number;       // Normalized spline t in [0, 1)
  lateral: number; // Offset from road center in meters
  kind: ObstacleKind;
}

export interface TrackPoint {
  x: number;
  z: number;
}

export interface ProjectGlbCatalogItem {
  id: string;
  name: string;
  category: 'structures' | 'safety' | 'lighting' | 'scenery' | 'vehicles';
  description: string;
  fileName: string;
  relativePath: string;
  glbUrl: string;
  optimizedUrl: string;
  cdnUrl?: string;
  sourceBytes: number;
  optimizedBytes: number;
  compressed: boolean;
  defaultScale: number;
  footprintRadius: number;
}

export type UserRole = 'guest' | 'racer' | 'track_creator' | 'lobby_host' | 'administrator';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  role: Exclude<UserRole, 'guest'>;
  emailVerified: boolean;
  provider?: string;
  carConfig?: VehicleConfig | null;
}

export interface AuthSessionResponse {
  authenticated: boolean;
  user: AuthUser | null;
  role: UserRole;
  supabaseConfigured: boolean;
  csrfToken?: string;
}

export interface TrackDefinition {
  id: string;
  mapCode?: string;
  version?: number;
  status?: 'published' | 'deleted';
  updatedAt?: number;
  creatorId?: string;
  ownerId?: string;
  isOwner?: boolean;
  propCount?: number;
  assetKey?: string;
  name: string;
  author: string;
  theme: TrackTheme;
  roadWidth: number;
  controlPoints: TrackPoint[];
  boostPads: number[]; // Normalized spline t values in [0, 1)
  obstacles?: ObstacleSpec[];
  elevationScale?: number;
  curbStyle?: CurbStyle;
  builderTrack?: BuilderTrackConfig;
  builderEnvironment?: BuilderEnvironmentConfig;
  placedProps?: PublishedPlacedProp[];
  isBuiltIn?: boolean;
  createdAt: number;
}

export interface TrackSample {
  x: number;
  y?: number;
  z: number;
  tx: number; // Unit forward tangent X
  tz: number; // Unit forward tangent Z
  nx: number; // Unit right-hand normal X (perpendicular to tangent)
  nz: number; // Unit right-hand normal Z
  t: number;  // Normalized [0, 1)
  s: number;  // Cumulative arc length in meters
}

export interface CompiledTrack {
  def: TrackDefinition;
  samples: TrackSample[];
  totalLength: number;
}

export interface RaceInput {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // -1 (left) .. +1 (right)
  dash: -1 | 0 | 1; // -1 left ram, +1 right ram
}

export interface RacerState {
  id: string;
  name: string;
  isBot: boolean;
  isConnected: boolean;
  ready: boolean;
  car: VehicleConfig;
  // Kinematic pose
  x: number;
  z: number;
  vx: number;
  vz: number;
  heading: number; // Radians, 0 = +Z, yaw around +Y: forward = (sin(h), cos(h))
  speed: number;   // Scalar forward/signed speed m/s
  steerAngle: number;
  // Dash state
  dashTimer: number;     // >0 while active ram dash
  dashCooldown: number;  // >0 while recharging
  dashDir: -1 | 0 | 1;
  stunTimer: number;     // >0 after getting rammed
  boostTimer: number;    // >0 after hitting a boost pad
  // Optional 3D open-world vertical & biome telemetry
  y?: number;
  vy?: number;
  distanceKm?: number;
  currentZone?: OpenWorldZoneId;
  // Race progress
  lap: number;           // 1-based current lap
  checkpoint: number;    // 0, 1, 2, 3 passed in current lap
  trackT: number;        // Current normalized spline position [0, 1)
  totalProgress: number; // Continuous sortable progress = (lap - 1) + trackT_wrapped
  finished: boolean;
  finishTimeMs: number | null;
  bestLapMs: number | null;
  lapStartMs: number;
  ramHits: number;
  position: number;      // 1-based rank
}

export interface HitEvent {
  id: string;
  attackerId: string;
  victimId: string;
  x: number;
  z: number;
  intensity: number; // 0.5..1.5
  kind?: 'ram' | 'obstacle' | 'cone' | 'prop';
  obstacleId?: string;
  timestamp: number;
}

export type RoomStatus = 'waiting' | 'countdown' | 'racing' | 'finished';

export interface RoomConfig {
  mode?: RoomMode;
  trackId: string;
  trackVersion?: number;
  trackMapCode?: string;
  laps: number;
  aiCount: number;
  weather?: WeatherPreset;
}

export interface RoomSnapshot {
  code: string;
  hostId: string;
  status: RoomStatus;
  countdownSec: number;
  elapsedMs: number;
  config: RoomConfig;
  pinnedTrack?: TrackDefinition;
  racers: RacerState[];
  inputAcks?: Record<string, number>;
  hitEvents: HitEvent[];
  brokenObstacleIds?: string[];
}

export type ClientMessage =
  | { type: 'room:create'; name: string; car: VehicleConfig; trackId?: string; weather?: WeatherPreset; mode?: RoomMode }
  | { type: 'room:join'; code: string; name: string; car: VehicleConfig }
  | { type: 'room:leave' }
  | { type: 'room:update_car'; name: string; car: VehicleConfig }
  | { type: 'room:update_config'; config: Partial<RoomConfig> }
  | { type: 'room:ready'; ready: boolean }
  | { type: 'room:start' }
  | { type: 'room:rematch' }
  | { type: 'openworld:warp'; zone: TrackTheme }
  | { type: 'openworld:weather'; weather: WeatherPreset }
  | { type: 'race:input'; input: RaceInput; sequence: number };

export type ServerMessage =
  | { type: 'welcome'; playerId: string; authenticated?: boolean; role?: UserRole }
  | { type: 'room:joined'; room: RoomSnapshot; playerId: string }
  | { type: 'room:state'; room: RoomSnapshot }
  | { type: 'room:error'; message: string }
  | { type: 'auth:expired'; message: string };
