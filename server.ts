import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import compression from 'compression';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import {
  attachOptionalAuth,
  isRequestAdmin,
  readAuthCookies,
  requireAuth,
  resolveAuthFromRequest,
  type AuthenticatedRequest,
} from './server/auth';
import { createAuthRouter } from './server/authRoutes';
import { isTokenRevoked, verifySupabaseJwt } from './server/jwt';
import {
  scanAndBuildProjectModelCatalog,
  startModelDirectoryWatcher,
} from './server/modelPipeline';
import { syncModelsToSupabaseStorage } from './server/supabaseModels';
import { getSupabaseAdmin, getSupabaseUrl } from './server/supabase';
import { GAME_MODELS_BUCKET, getSupabaseStoragePublicBaseUrl } from './src/shared/modelUrls';
import {
  corsMiddleware,
  csrfProtectionMiddleware,
  isOriginAllowed,
  securityHeadersMiddleware,
} from './server/security';
import {
  createCommunityTrack,
  deleteCommunityTrack,
  deleteUserStudioDraft,
  getTrackById,
  getTrackByMapCode,
  getTrackStoreStatus,
  initializeTrackStore,
  listTracks,
  listUserStudioDrafts,
  probeSupabaseTrackStoreIfNeeded,
  TrackValidationError,
  updateCommunityTrack,
  upsertUserStudioDraft,
} from './server/store';
import { compileTrack, STARTER_TRACKS } from './src/shared/trackMath';
import { buildWorldOBBs } from './src/shared/propColliders';
import {
  getDefaultWeatherForTheme,
  isTrackTheme,
  isWeatherPreset,
  normalizeWeatherPreset,
} from './src/shared/weather';
import { CAR_MODELS } from './src/shared/carCatalog';
import {
  computeBotInput,
  createGridRacers,
  DEFAULT_CAR_CONFIG,
  recoverCircuitVehicle,
  resolveObstacleCollisions,
  resolvePlacedPropCollisions,
  resolveVehicleCollisions,
  sanitizeVehicleConfig,
  stepVehicle,
  updateStandings,
} from './src/shared/physics';
import {
  computeOpenWorldBotInput,
  createOpenWorldRacers,
  OPEN_WORLD_TRACK_DEF,
  OPEN_WORLD_TRACK_ID,
  recoverOpenWorldVehicle,
  stepOpenWorldVehicle,
  warpRacerToZone,
} from './src/shared/openWorld';
import type {
  ClientMessage,
  CompiledTrack,
  HitEvent,
  RaceInput,
  RacerState,
  RoomConfig,
  RoomSnapshot,
  RoomStatus,
  ServerMessage,
  TrackDefinition,
  UserRole,
  VehicleConfig,
  WheelId,
  WingId,
  WorldOBB,
} from './src/shared/types';

const PORT = Number(process.env.PORT) || 3000;
const SERVER_TICK_MS = 1000 / 30;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const BOT_NAMES = ['Vortex', 'Kestrel', 'Apex-9', 'Drifter', 'Torque', 'Camber'];
const BOT_FLEET_IDS = [
  'bmw_m3_gtr_e46',
  'mclaren_650s_gt3_2015',
  'cadillac_ctsv_2004',
  'panoz_gtr1_1997',
  'ferrari_sf26_2026',
  'audi_r8c_1999',
];
const BOT_WINGS: WingId[] = ['gt_wing', 'ducktail', 'twin_fin'];
const BOT_WHEELS: WheelId[] = ['alloy_5', 'aero_disc', 'deep_dish'];

interface ConnectedPlayer {
  id: string;
  userId: string | null;
  role: UserRole;
  accessToken: string | null;
  sessionId: string | null;
  tokenExpMs: number | null;
  ws: WebSocket;
  name: string;
  car: VehicleConfig;
  ready: boolean;
  input: RaceInput;
  inputSequence: number;
  inputAck: number;
}

interface Room {
  code: string;
  hostId: string;
  status: RoomStatus;
  countdownMs: number;
  elapsedMs: number;
  config: RoomConfig;
  pinnedTrack: TrackDefinition;
  players: Map<string, ConnectedPlayer>;
  racers: RacerState[];
  compiledTrack: CompiledTrack | null;
  placedPropBoxes: WorldOBB[];
  pendingHits: HitEvent[];
  brokenObstacleUntil: Map<string, number>;
  lastTickAt: number;
  lastActivityAt: number;
}

function makeRoomCode(rooms: Map<string, Room>): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return `RM${Date.now().toString(36).toUpperCase().slice(-4)}`;
}

function makeBotCar(idx: number): VehicleConfig {
  const modelId = BOT_FLEET_IDS[idx % BOT_FLEET_IDS.length];
  const spec = CAR_MODELS.find((m) => m.id === modelId) ?? CAR_MODELS[0];
  return {
    modelId: spec.id,
    chassis: spec.chassis,
    wing: BOT_WINGS[idx % BOT_WINGS.length],
    wheels: BOT_WHEELS[idx % BOT_WHEELS.length],
    primaryColor: spec.primaryColor,
    accentColor: spec.accentColor,
    finish: idx % 2 === 0 ? 'metallic' : 'matte',
    stats: {
      speed: 6,
      accel: 6,
      handling: 6,
      ram: 6,
    },
  };
}

function sendTo(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function buildSnapshot(room: Room): RoomSnapshot {
  const racers: RacerState[] =
    room.status === 'waiting'
      ? Array.from(room.players.values()).map((p, idx) => ({
          id: p.id,
          name: p.name,
          isBot: false,
          isConnected: true,
          ready: p.ready,
          car: p.car,
          x: 0,
          z: 0,
          vx: 0,
          vz: 0,
          heading: 0,
          speed: 0,
          steerAngle: 0,
          dashTimer: 0,
          dashCooldown: 0,
          dashDir: 0,
          stunTimer: 0,
          boostTimer: 0,
          lap: 1,
          checkpoint: 0,
          trackT: 0,
          totalProgress: 0,
          finished: false,
          finishTimeMs: null,
          bestLapMs: null,
          lapStartMs: 0,
          ramHits: 0,
          position: idx + 1,
        }))
      : room.racers;

  const now = Date.now();
  const brokenObstacleIds: string[] = [];
  for (const [id, until] of room.brokenObstacleUntil.entries()) {
    if (now < until) brokenObstacleIds.push(id);
  }

  return {
    code: room.code,
    hostId: room.hostId,
    status: room.status,
    countdownSec: Math.ceil(Math.max(0, room.countdownMs) / 1000),
    elapsedMs: Math.round(room.elapsedMs),
    config: room.config,
    pinnedTrack: room.pinnedTrack,
    racers,
    inputAcks: Object.fromEntries(
      Array.from(room.players.values(), (player) => [player.id, player.inputAck]),
    ),
    hitEvents: room.pendingHits,
    brokenObstacleIds,
  };
}

function broadcastRoom(room: Room): void {
  const snapshot = buildSnapshot(room);
  const payload = JSON.stringify({ type: 'room:state', room: snapshot } satisfies ServerMessage);
  for (const player of room.players.values()) {
    if (player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(payload);
    }
  }
  room.pendingHits = [];
}

function startRaceInRoom(room: Room): void {
  for (const player of room.players.values()) {
    player.input = { throttle: 0, brake: 0, steer: 0, dash: 0 };
    player.inputSequence = 0;
    player.inputAck = 0;
  }

  const entries: Array<{ id: string; name: string; isBot: boolean; car: VehicleConfig; ready: boolean }> = [];
  for (const p of room.players.values()) {
    entries.push({
      id: p.id,
      name: p.name,
      isBot: false,
      car: p.car,
      ready: true,
    });
  }

  const maxRacers = 6;
  const botsToAdd = Math.max(0, Math.min(room.config.aiCount, maxRacers - entries.length));
  for (let i = 0; i < botsToAdd; i++) {
    entries.push({
      id: `bot-${i + 1}`,
      name: `${BOT_NAMES[i % BOT_NAMES.length]} (AI)`,
      isBot: true,
      car: makeBotCar(i),
      ready: true,
    });
  }

  if (room.config.mode === 'open_world') {
    room.pinnedTrack = OPEN_WORLD_TRACK_DEF;
    room.compiledTrack = null;
    room.placedPropBoxes = [];
    room.racers = createOpenWorldRacers(entries, 'alpine');
    room.status = 'racing';
    room.countdownMs = 0;
  } else {
    const trackDef = room.pinnedTrack ?? getTrackById(room.config.trackId) ?? STARTER_TRACKS[0];
    room.pinnedTrack = trackDef;
    const compiled = compileTrack(trackDef, 240);
    room.compiledTrack = compiled;
    const boxes: WorldOBB[] = [];
    for (const prop of trackDef.placedProps ?? []) {
      if (prop.solidPhysics === false || !prop.colliders || prop.colliders.length === 0) continue;
      boxes.push(
        ...buildWorldOBBs(
          prop.instanceId,
          prop.colliders,
          prop.position,
          prop.rotation[1],
          prop.scale,
        ),
      );
    }
    room.placedPropBoxes = boxes;
    room.racers = createGridRacers(entries, compiled);
    room.status = 'countdown';
    room.countdownMs = 3000;
  }

  room.elapsedMs = 0;
  room.pendingHits = [];
  room.brokenObstacleUntil.clear();
  room.lastTickAt = Date.now();
  broadcastRoom(room);
}

export async function createTurboDrifterApp(options?: {
  enableVite?: boolean;
  enableModelWatcher?: boolean;
  enableRaceLoop?: boolean;
}) {
  const enableVite = options?.enableVite ?? process.env.NODE_ENV !== 'production';
  const enableModelWatcher = options?.enableModelWatcher ?? true;
  const enableRaceLoop = options?.enableRaceLoop ?? true;

  const rooms = new Map<string, Room>();
  const app = express();
  app.set('trust proxy', 1);

  app.use(securityHeadersMiddleware);
  app.use(corsMiddleware);
  app.use(
    compression({
      threshold: 512,
      filter: (req, res) => {
        if (req.path.endsWith('.glb')) return true;
        return compression.filter(req, res);
      },
    }),
  );
  app.use(express.json({ limit: '4mb' }));

  // CSRF Origin + Double-Submit Token Protection on all /api mutations
  app.use('/api', csrfProtectionMiddleware);
  app.use('/api/auth', createAuthRouter());

  if (enableModelWatcher) {
    void scanAndBuildProjectModelCatalog(false);
    if (getSupabaseAdmin()) {
      void syncModelsToSupabaseStorage()
        .then((res) => {
          if (!res.skipped && res.uploadedCount > 0) {
            console.log(
              `Synced ${res.uploadedCount} 3D model asset(s) to Supabase Storage (${res.unchangedCount} unchanged).`,
            );
          }
        })
        .catch(() => {});
    }
    startModelDirectoryWatcher(() => {
      if (getSupabaseAdmin()) {
        void syncModelsToSupabaseStorage().catch(() => {});
      }
    });
  }

  await initializeTrackStore();

  app.get('/api/health', async (_req, res) => {
    await probeSupabaseTrackStoreIfNeeded(10_000);
    const storeStatus = getTrackStoreStatus();
    res.json({
      ok: true,
      rooms: rooms.size,
      tracks: listTracks().length,
      databaseTracks: storeStatus.databaseTracks,
      tracksStorage: storeStatus.storage,
      supabaseTracksReady: storeStatus.supabaseTracksReady,
      supabaseKeyKind: storeStatus.supabaseKeyKind,
      ...(storeStatus.lastError ? { tracksDbError: storeStatus.lastError } : {}),
    });
  });

  app.get('/api/models/config', (_req, res) => {
    const cdnBaseUrl = getSupabaseStoragePublicBaseUrl(getSupabaseUrl(), GAME_MODELS_BUCKET);
    res.json({
      cdnBaseUrl,
      bucket: GAME_MODELS_BUCKET,
    });
  });

  app.get('/api/models/catalog', async (req, res) => {
    try {
      const force = req.query.refresh === '1';
      const models = await scanAndBuildProjectModelCatalog(force);
      const cdnBaseUrl = getSupabaseStoragePublicBaseUrl(getSupabaseUrl(), GAME_MODELS_BUCKET);
      res.json({ models, cdnBaseUrl });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Catalog scan failed' });
    }
  });

  // Public track browse for guests + signed-in users; scope=mine requires authenticated creator or admin
  app.get('/api/tracks', attachOptionalAuth, async (req: AuthenticatedRequest, res) => {
    await probeSupabaseTrackStoreIfNeeded(30_000);
    const query = typeof req.query.q === 'string' ? req.query.q : undefined;
    const scope = req.query.scope === 'mine' ? 'mine' : 'all';
    const isAdmin = isRequestAdmin(req);

    if (scope === 'mine' && !req.authUser && !isAdmin) {
      res.status(401).json({ error: 'Sign in to view and manage your custom tracks.' });
      return;
    }

    const creatorId = req.authUser?.id ?? null;
    res.json({
      tracks: listTracks({
        query,
        scope,
        creatorId,
        isAdmin,
        hydrateAssets: true,
      }),
    });
  });

  app.get('/api/tracks/code/:mapCode', attachOptionalAuth, (req: AuthenticatedRequest, res) => {
    const creatorId = req.authUser?.id ?? null;
    const isAdmin = isRequestAdmin(req);
    const track = getTrackByMapCode(String(req.params.mapCode || ''), { creatorId, isAdmin });
    if (!track) {
      res.status(404).json({ error: 'Track not found for that Map Code.' });
      return;
    }
    res.json({ track });
  });

  app.get('/api/tracks/:id', attachOptionalAuth, (req: AuthenticatedRequest, res) => {
    const creatorId = req.authUser?.id ?? null;
    const isAdmin = isRequestAdmin(req);
    const track = getTrackById(String(req.params.id || ''), { creatorId, isAdmin });
    if (!track) {
      res.status(404).json({ error: 'Track not found.' });
      return;
    }
    res.json({ track });
  });

  const parseCommunityTrackBody = (
    body: Record<string, unknown>,
    authorFallback: string | undefined,
  ) => ({
    name: String(body.name ?? 'Custom Circuit'),
    author: authorFallback || String(body.author ?? 'Driver'),
    theme: isTrackTheme(body.theme) ? body.theme : 'alpine',
    roadWidth: Number(body.roadWidth ?? 18),
    controlPoints: body.controlPoints as Parameters<typeof createCommunityTrack>[0]['controlPoints'],
    boostPads: Array.isArray(body.boostPads) ? body.boostPads : [0.15, 0.55],
    obstacles: Array.isArray(body.obstacles) ? body.obstacles : [],
    elevationScale: typeof body.elevationScale === 'number' ? body.elevationScale : undefined,
    curbStyle: body.curbStyle as Parameters<typeof createCommunityTrack>[0]['curbStyle'],
    builderTrack: body.builderTrack as Parameters<typeof createCommunityTrack>[0]['builderTrack'],
    builderEnvironment: body.builderEnvironment as Parameters<typeof createCommunityTrack>[0]['builderEnvironment'],
    placedProps: Array.isArray(body.placedProps) ? body.placedProps : undefined,
  });

  // Protected Track Publishing: requires authenticated Supabase user; binds canonical ownerId = req.authUser.id
  app.post('/api/tracks', requireAuth, async (req: AuthenticatedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(body.controlPoints) || body.controlPoints.length < 5) {
      res.status(400).json({ error: 'Track must have at least 5 control points.' });
      return;
    }
    try {
      const ownerUuid = req.authUser!.id;
      const created = await createCommunityTrack(
        parseCommunityTrackBody(body, req.authUser!.name),
        { creatorId: ownerUuid, ownerId: ownerUuid },
      );
      res.status(201).json({ track: created });
    } catch (err) {
      if (err instanceof TrackValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to publish track.' });
    }
  });

  app.put('/api/tracks/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(body.controlPoints) || body.controlPoints.length < 5) {
      res.status(400).json({ error: 'Track must have at least 5 control points.' });
      return;
    }
    const creatorId = req.authUser!.id;
    const isAdmin = isRequestAdmin(req);
    try {
      const result = await updateCommunityTrack(
        String(req.params.id || ''),
        { creatorId, isAdmin },
        parseCommunityTrackBody(body, req.authUser!.name),
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ track: result.track });
    } catch (err) {
      if (err instanceof TrackValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update track.' });
    }
  });

  app.delete('/api/tracks/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const creatorId = req.authUser!.id;
    const isAdmin = isRequestAdmin(req);
    const result = await deleteCommunityTrack(String(req.params.id || ''), { creatorId, isAdmin });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  // Cloud Studio Drafts (Supabase `public.studio_drafts`)
  app.get('/api/drafts', requireAuth, async (req: AuthenticatedRequest, res) => {
    const drafts = await listUserStudioDrafts(req.authUser!.id);
    res.json({ drafts });
  });

  app.put('/api/drafts/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const body = req.body ?? {};
    if (!body.track || !body.environment) {
      res.status(400).json({ error: 'Invalid studio draft payload.' });
      return;
    }
    const saved = await upsertUserStudioDraft(req.authUser!.id, {
      id: String(req.params.id || body.id || ''),
      name: String(body.name ?? 'Untitled Circuit'),
      createdAt: Number(body.createdAt) || Date.now(),
      updatedAt: Date.now(),
      track: body.track,
      environment: body.environment,
      props: Array.isArray(body.props) ? body.props : [],
      sourceTrackId: typeof body.sourceTrackId === 'string' ? body.sourceTrackId : undefined,
      mapCode: typeof body.mapCode === 'string' ? body.mapCode : undefined,
      version: typeof body.version === 'number' ? body.version : undefined,
    });
    if (!saved.ok) {
      res.status(saved.status || 503).json({ error: saved.error });
      return;
    }
    res.json({ draft: saved.draft });
  });

  app.delete('/api/drafts/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const deleted = await deleteUserStudioDraft(req.authUser!.id, String(req.params.id || ''));
    if (!deleted.ok) {
      res.status(deleted.status || 503).json({ error: deleted.error });
      return;
    }
    res.json({ ok: true });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
    verifyClient: (info, done) => {
      const origin = info.origin || info.req.headers.origin;
      if (origin && !isOriginAllowed(origin, info.req)) {
        done(false, 403, 'WebSocket origin not allowed.');
        return;
      }
      done(true);
    },
  });

  let raceLoopInterval: ReturnType<typeof setInterval> | null = null;
  if (enableRaceLoop) {
    raceLoopInterval = setInterval(() => {
      const now = Date.now();
      for (const room of rooms.values()) {
        if (room.status !== 'countdown' && room.status !== 'racing') continue;
        const rawDt = (now - room.lastTickAt) / 1000;
        room.lastTickAt = now;
        const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

        if (room.status === 'countdown') {
          room.countdownMs -= dt * 1000;
          if (room.countdownMs <= 0) {
            room.countdownMs = 0;
            room.status = 'racing';
          }
        } else if (
          room.status === 'racing' &&
          (room.config.mode === 'open_world' || room.compiledTrack)
        ) {
          room.elapsedMs += dt * 1000;
          let botCounter = 0;
          const roomWeather = normalizeWeatherPreset(
            room.config.weather,
            room.pinnedTrack?.theme ?? 'alpine',
          );

          if (room.config.mode === 'open_world') {
            for (const racer of room.racers) {
              let input: RaceInput = { throttle: 0, brake: 0, steer: 0, dash: 0, handbrake: 0, nitro: 0 };
              if (racer.isBot) {
                input = computeOpenWorldBotInput(racer, room.racers, botCounter++);
              } else {
                const p = room.players.get(racer.id);
                if (p) {
                  input = p.input;
                  p.inputAck = p.inputSequence;
                  p.input = { ...p.input, dash: 0 };
                }
              }
              stepOpenWorldVehicle(racer, input, dt, room.elapsedMs, roomWeather);
            }

            const hits = resolveVehicleCollisions(room.racers, now);
            if (hits.length > 0) room.pendingHits.push(...hits);
            updateStandings(room.racers);

            const connectedHumans = room.racers.filter((r) => !r.isBot && r.isConnected);
            if (connectedHumans.length === 0) {
              room.status = 'finished';
              room.lastActivityAt = now;
              broadcastRoom(room);
              continue;
            }
          } else if (room.compiledTrack) {
            for (const racer of room.racers) {
              let input: RaceInput = { throttle: 0, brake: 0, steer: 0, dash: 0, handbrake: 0, nitro: 0 };
              if (racer.isBot) {
                input = computeBotInput(racer, room.racers, room.compiledTrack, botCounter++);
              } else {
                const p = room.players.get(racer.id);
                if (p) {
                  input = p.input;
                  p.inputAck = p.inputSequence;
                  p.input = { ...p.input, dash: 0 };
                }
              }
              stepVehicle(
                racer,
                input,
                room.compiledTrack,
                dt,
                room.elapsedMs,
                room.config.laps,
                roomWeather,
              );
            }

            const hits = resolveVehicleCollisions(room.racers, now);
            if (hits.length > 0) room.pendingHits.push(...hits);

            const obsHits = resolveObstacleCollisions(
              room.racers,
              room.compiledTrack,
              room.brokenObstacleUntil,
              now,
            );
            if (obsHits.length > 0) room.pendingHits.push(...obsHits);

            if (room.placedPropBoxes.length > 0) {
              const propHits = resolvePlacedPropCollisions(
                room.racers,
                room.placedPropBoxes,
                room.compiledTrack,
                now,
              );
              if (propHits.length > 0) room.pendingHits.push(...propHits);
            }

            updateStandings(room.racers);

            const humanRacers = room.racers.filter((r) => !r.isBot);
            const connectedHumans = humanRacers.filter((r) => r.isConnected);
            const allHumansFinished =
              humanRacers.length > 0 &&
              (connectedHumans.length === 0 || connectedHumans.every((r) => r.finished));
            if (allHumansFinished) {
              room.status = 'finished';
              room.lastActivityAt = now;
              broadcastRoom(room);
              continue;
            }
          }
        }

        broadcastRoom(room);
      }
    }, SERVER_TICK_MS);
  }

  const HEARTBEAT_MS = 30_000;
  const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;
  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      const tracked = client as WebSocket & { isAlive?: boolean };
      if (tracked.isAlive === false) {
        client.terminate();
        continue;
      }
      tracked.isAlive = false;
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      const hasOpenSocket = Array.from(room.players.values()).some(
        (p) => p.ws.readyState === WebSocket.OPEN || p.ws.readyState === WebSocket.CONNECTING,
      );
      if (!hasOpenSocket || (now - room.lastActivityAt > ROOM_IDLE_TTL_MS && room.status !== 'racing')) {
        rooms.delete(code);
      }
    }
  }, HEARTBEAT_MS);
  heartbeatInterval.unref?.();

  wss.on('connection', async (ws, req) => {
    (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
    ws.on('pong', () => {
      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
    });

    const authResolved = await resolveAuthFromRequest(req as express.Request);

    // If the client presented an invalid/expired/revoked auth cookie, reject rather than silently spoofing
    if (authResolved.failureReason) {
      sendTo(ws, {
        type: 'auth:expired',
        message: authResolved.failureReason,
      });
      ws.close(1008, 'Authentication session expired or invalid');
      return;
    }

    const { accessToken } = readAuthCookies(req);
    let sessionId: string | null = null;
    let tokenExpMs: number | null = null;
    if (accessToken && authResolved.user) {
      try {
        const claims = await verifySupabaseJwt(accessToken);
        sessionId = claims.sessionId;
        tokenExpMs = claims.exp * 1000;
      } catch {
        ws.close(1008, 'Authentication verification failed');
        return;
      }
    }

    const boundUser = authResolved.user;
    const playerId = boundUser
      ? `usr-${boundUser.id}`
      : `guest-${crypto.randomBytes(4).toString('hex')}`;
    const playerRole: UserRole = boundUser ? boundUser.role : 'guest';
    let currentRoomCode: string | null = null;

    sendTo(ws, {
      type: 'welcome',
      playerId,
      authenticated: Boolean(boundUser),
      role: playerRole,
    });

    const leaveCurrentRoom = () => {
      if (!currentRoomCode) return;
      const room = rooms.get(currentRoomCode);
      currentRoomCode = null;
      if (!room) return;
      const existing = room.players.get(playerId);
      // Only remove if this exact WebSocket owns the slot (prevents multi-tab close from kicking active tab)
      if (!existing || existing.ws !== ws) return;
      room.players.delete(playerId);

      if (room.status === 'countdown' || room.status === 'racing') {
        const racer = room.racers.find((r) => r.id === playerId);
        if (racer) {
          racer.isConnected = false;
        }
      }

      if (room.players.size === 0) {
        rooms.delete(room.code);
        return;
      }
      if (room.hostId === playerId) {
        const nextHost = room.players.keys().next().value;
        if (nextHost) {
          room.hostId = nextHost;
          const nextPlayer = room.players.get(nextHost);
          if (nextPlayer && nextPlayer.role !== 'administrator') {
            nextPlayer.role = 'lobby_host';
          }
        }
      }

      if (room.status === 'racing') {
        const humanRacers = room.racers.filter((r) => !r.isBot);
        const connectedHumans = humanRacers.filter((r) => r.isConnected);
        if (humanRacers.length > 0 && (connectedHumans.length === 0 || connectedHumans.every((r) => r.finished))) {
          room.status = 'finished';
        }
      }
      room.lastActivityAt = Date.now();
      broadcastRoom(room);
    };

    const ensureWsSessionStillValid = async (): Promise<boolean> => {
      if (!boundUser || !accessToken) return true;
      if (tokenExpMs && Date.now() >= tokenExpMs) {
        sendTo(ws, { type: 'auth:expired', message: 'Your session has expired. Please sign in again.' });
        leaveCurrentRoom();
        ws.close(1008, 'Session expired');
        return false;
      }
      if (await isTokenRevoked(accessToken, sessionId)) {
        sendTo(ws, { type: 'auth:expired', message: 'Your session was signed out.' });
        leaveCurrentRoom();
        ws.close(1008, 'Session revoked');
        return false;
      }
      return true;
    };

    ws.on('message', async (raw) => {
      if (!(await ensureWsSessionStillValid())) return;

      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }

      if (msg.type === 'room:create') {
        leaveCurrentRoom();
        const code = makeRoomCode(rooms);
        const safeName = (
          boundUser ? msg.name || boundUser.name : msg.name || 'Guest Driver'
        )
          .trim()
          .slice(0, 18) || 'Driver';
        const safeCar = sanitizeVehicleConfig(msg.car) ?? DEFAULT_CAR_CONFIG;

        const player: ConnectedPlayer = {
          id: playerId,
          userId: boundUser?.id ?? null,
          role: boundUser ? (boundUser.role === 'administrator' ? 'administrator' : 'lobby_host') : 'lobby_host',
          accessToken: accessToken ?? null,
          sessionId,
          tokenExpMs,
          ws,
          name: safeName,
          car: safeCar,
          ready: true,
          input: { throttle: 0, brake: 0, steer: 0, dash: 0, handbrake: 0, nitro: 0 },
          inputSequence: 0,
          inputAck: 0,
        };
        const roomMode = msg.mode === 'open_world' ? 'open_world' : 'circuit';
        const initialTrack =
          roomMode === 'open_world'
            ? OPEN_WORLD_TRACK_DEF
            : (msg.trackId && getTrackById(msg.trackId)) || STARTER_TRACKS[0];
        const now = Date.now();
        const room: Room = {
          code,
          hostId: playerId,
          status: 'waiting',
          countdownMs: 0,
          elapsedMs: 0,
          config: {
            mode: roomMode,
            trackId: initialTrack.id,
            trackVersion: initialTrack.version ?? 1,
            trackMapCode: initialTrack.mapCode,
            laps: 3,
            aiCount: 3,
            weather: normalizeWeatherPreset(msg.weather, initialTrack.theme),
          },
          pinnedTrack: initialTrack,
          players: new Map([[playerId, player]]),
          racers: [],
          compiledTrack: null,
          placedPropBoxes: [],
          pendingHits: [],
          brokenObstacleUntil: new Map(),
          lastTickAt: now,
          lastActivityAt: now,
        };
        rooms.set(code, room);
        currentRoomCode = code;
        sendTo(ws, { type: 'room:joined', room: buildSnapshot(room), playerId });
        return;
      }

      if (msg.type === 'room:join') {
        const code = String(msg.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendTo(ws, { type: 'room:error', message: `Room "${code}" not found.` });
          return;
        }
        if (room.status !== 'waiting') {
          sendTo(ws, { type: 'room:error', message: 'Race already in progress in that room.' });
          return;
        }
        const existingInTarget = room.players.get(playerId);
        if (!existingInTarget && room.players.size >= 6) {
          sendTo(ws, { type: 'room:error', message: 'Room is full (max 6 players).' });
          return;
        }
        leaveCurrentRoom();

        const safeName = (
          boundUser ? msg.name || boundUser.name : msg.name || 'Guest Driver'
        )
          .trim()
          .slice(0, 18) || 'Driver';
        const safeCar = sanitizeVehicleConfig(msg.car) ?? DEFAULT_CAR_CONFIG;

        const player: ConnectedPlayer = {
          id: playerId,
          userId: boundUser?.id ?? null,
          role: existingInTarget?.role ?? playerRole,
          accessToken: accessToken ?? null,
          sessionId,
          tokenExpMs,
          ws,
          name: safeName,
          car: safeCar,
          ready: true,
          input: { throttle: 0, brake: 0, steer: 0, dash: 0, handbrake: 0, nitro: 0 },
          inputSequence: 0,
          inputAck: 0,
        };
        room.players.set(playerId, player);
        if (existingInTarget && existingInTarget.ws !== ws) {
          try {
            existingInTarget.ws.close(4001, 'Superseded by newer tab');
          } catch {
            // ignore
          }
        }
        room.lastActivityAt = Date.now();
        currentRoomCode = code;
        sendTo(ws, { type: 'room:joined', room: buildSnapshot(room), playerId });
        broadcastRoom(room);
        return;
      }

      if (!currentRoomCode) return;
      const room = rooms.get(currentRoomCode);
      if (!room) return;
      const player = room.players.get(playerId);
      if (!player || player.ws !== ws) return;

      room.lastActivityAt = Date.now();

      if (msg.type === 'room:leave') {
        leaveCurrentRoom();
      } else if (msg.type === 'room:update_car') {
        const trimmed = typeof msg.name === 'string' ? msg.name.trim().slice(0, 18) : '';
        if (trimmed) player.name = trimmed;
        const safeCar = sanitizeVehicleConfig(msg.car);
        if (safeCar) player.car = safeCar;
        broadcastRoom(room);
      } else if (msg.type === 'room:ready') {
        player.ready = Boolean(msg.ready);
        broadcastRoom(room);
      } else if (msg.type === 'room:update_config') {
        if (room.hostId !== playerId) {
          sendTo(ws, { type: 'room:error', message: 'Only the room host can update race settings.' });
          return;
        }
        if (room.status !== 'waiting') return;

        if (msg.config.mode === 'open_world' || msg.config.mode === 'circuit') {
          room.config.mode = msg.config.mode;
          if (msg.config.mode === 'open_world') {
            room.config.trackId = OPEN_WORLD_TRACK_ID;
            room.config.trackVersion = OPEN_WORLD_TRACK_DEF.version ?? 1;
            room.config.trackMapCode = OPEN_WORLD_TRACK_DEF.mapCode;
            room.pinnedTrack = OPEN_WORLD_TRACK_DEF;
          } else if (room.config.trackId === OPEN_WORLD_TRACK_ID) {
            const fallback = STARTER_TRACKS[0];
            room.config.trackId = fallback.id;
            room.config.trackVersion = fallback.version ?? 1;
            room.config.trackMapCode = fallback.mapCode;
            room.pinnedTrack = fallback;
          }
        }
        if (msg.config.trackId && msg.config.trackId !== OPEN_WORLD_TRACK_ID) {
          const nextTrack = getTrackById(msg.config.trackId);
          if (!nextTrack) {
            sendTo(ws, {
              type: 'room:error',
              message: 'Selected track is unavailable or was deleted.',
            });
            return;
          }
          room.config.trackId = nextTrack.id;
          room.config.trackVersion = nextTrack.version ?? 1;
          room.config.trackMapCode = nextTrack.mapCode;
          room.pinnedTrack = nextTrack;
        }
        if (isWeatherPreset(msg.config.weather)) {
          room.config.weather = normalizeWeatherPreset(
            msg.config.weather,
            room.pinnedTrack?.theme ?? 'alpine',
          );
        }
        if (typeof msg.config.laps === 'number' && Number.isFinite(msg.config.laps)) {
          room.config.laps = Math.max(1, Math.min(5, Math.round(msg.config.laps)));
        }
        if (typeof msg.config.aiCount === 'number' && Number.isFinite(msg.config.aiCount)) {
          room.config.aiCount = Math.max(0, Math.min(5, Math.round(msg.config.aiCount)));
        }
        broadcastRoom(room);
      } else if (msg.type === 'room:start') {
        if (room.hostId !== playerId) {
          sendTo(ws, { type: 'room:error', message: 'Only the room host can start the race.' });
          return;
        }
        if (room.status === 'waiting') {
          startRaceInRoom(room);
        }
      } else if (msg.type === 'room:rematch') {
        if (room.hostId !== playerId) {
          sendTo(ws, { type: 'room:error', message: 'Only the room host can trigger a rematch.' });
          return;
        }
        if (room.status !== 'finished' && room.config.mode !== 'open_world') return;
        room.status = 'waiting';
        room.racers = [];
        room.brokenObstacleUntil.clear();
        room.pinnedTrack =
          room.config.mode === 'open_world'
            ? OPEN_WORLD_TRACK_DEF
            : getTrackById(room.config.trackId) ?? room.pinnedTrack;
        broadcastRoom(room);
      } else if (msg.type === 'openworld:warp') {
        if (room.config.mode !== 'open_world' || room.status !== 'racing') return;
        if (!isTrackTheme(msg.zone)) return;
        const racer = room.racers.find((r) => r.id === playerId);
        if (racer) {
          warpRacerToZone(racer, msg.zone, 0);
          player.input = { throttle: 0, brake: 0, steer: 0, dash: 0, handbrake: 0, nitro: 0 };
          player.inputAck = player.inputSequence;
          broadcastRoom(room);
        }
      } else if (msg.type === 'openworld:weather') {
        if (room.config.mode !== 'open_world') return;
        if (!isWeatherPreset(msg.weather)) return;
        room.config.weather = normalizeWeatherPreset(msg.weather, 'alpine');
        broadcastRoom(room);
      } else if (msg.type === 'race:recover') {
        if (room.status !== 'racing') return;
        const racer = room.racers.find((r) => r.id === playerId);
        if (!racer) return;
        const recovered =
          room.config.mode === 'open_world'
            ? recoverOpenWorldVehicle(racer, room.racers)
            : room.compiledTrack
              ? recoverCircuitVehicle(racer, room.compiledTrack, room.racers)
              : false;
        if (recovered) {
          player.input = { throttle: 0, brake: 0, steer: 0, dash: 0, handbrake: 0, nitro: 0 };
          player.inputAck = player.inputSequence;
          broadcastRoom(room);
        }
      } else if (msg.type === 'race:input') {
        if (room.status !== 'racing') return;
        if (!msg.input || typeof msg.input !== 'object') return;
        if (!Number.isSafeInteger(msg.sequence) || msg.sequence <= player.inputSequence) return;
        const clampUnit = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
        };
        const clampSigned = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.max(-1, Math.min(1, n)) : 0;
        };
        player.inputSequence = msg.sequence;
        player.input = {
          throttle: clampUnit(msg.input.throttle),
          brake: clampUnit(msg.input.brake),
          steer: clampSigned(msg.input.steer),
          dash: msg.input.dash === -1 || msg.input.dash === 1 ? msg.input.dash : (player.input.dash || 0),
          handbrake: clampUnit(msg.input.handbrake),
          nitro: clampUnit(msg.input.nitro),
        };
      }
    });

    ws.on('close', () => {
      leaveCurrentRoom();
    });
  });

  // Serve optimized 3D car models and textures from public/models (with dist/models fallback)
  const modelsStaticDirs = [
    path.resolve(process.cwd(), 'public/models'),
    path.resolve(process.cwd(), 'dist/models'),
  ];
  for (const dir of modelsStaticDirs) {
    app.use(
      '/optimized-models',
      express.static(dir, {
        maxAge: '365d',
        immutable: true,
      }),
    );
    app.use(
      '/models',
      express.static(dir, {
        maxAge: '365d',
        immutable: true,
      }),
    );
  }
  app.use('/optimized-models', (_req, res) => {
    res.status(404).end();
  });
  app.use('/models', (_req, res) => {
    res.status(404).end();
  });
  app.use(
    '/src/assets/images',
    express.static(path.resolve(process.cwd(), 'src/assets/images'), {
      maxAge: '365d',
      immutable: true,
    }),
  );
  app.use('/src/assets/images', (_req, res) => {
    res.status(404).end();
  });

  if (enableVite) {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use((req, res, next) => {
      if (req.path !== '/@vite/client') {
        next();
        return;
      }
      delete req.headers['if-none-match'];
      const chunks: Buffer[] = [];
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      res.write = ((chunk: unknown, encoding?: BufferEncoding) => {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding));
        }
        return true;
      }) as typeof res.write;
      res.end = ((chunk?: unknown, encodingOrCb?: BufferEncoding | (() => void), cb?: () => void) => {
        if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk, typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8'),
          );
        }
        const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
        const body = Buffer.concat(chunks)
          .toString('utf8')
          .replace('transport.connect(createHMRHandler(handleMessage));', '/* HMR WebSocket disabled */');
        res.removeHeader('Content-Length');
        res.write = origWrite;
        res.end = origEnd;
        return origEnd(body, 'utf8', callback);
      }) as typeof res.end;
      next();
    });
    app.use(vite.middlewares);
  } else if (options?.enableVite === undefined) {
    const distDir = path.resolve(process.cwd(), 'dist');
    const publicDir = path.resolve(process.cwd(), 'public');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '30d',
        immutable: true,
      }),
    );
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.use(express.static(publicDir, { maxAge: '7d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return {
    app,
    server,
    wss,
    rooms,
    close: async () => {
      if (raceLoopInterval) clearInterval(raceLoopInterval);
      clearInterval(heartbeatInterval);
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function bootstrap() {
  const { server } = await createTurboDrifterApp();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Turbo Drifter server running on http://localhost:${PORT}`);
  });
}

const isEntry = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url),
);
if (isEntry) {
  void bootstrap();
}
