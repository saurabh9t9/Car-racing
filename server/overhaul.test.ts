import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createTurboDrifterApp } from '../server';
import { resetStoreCacheForTests } from './store';
import { DEFAULT_CAR_CONFIG } from '../src/shared/physics';
import type { RoomSnapshot } from '../src/shared/types';

function connectWs(url: string) {
  return new Promise<{
    ws: WebSocket;
    messages: Array<Record<string, unknown>>;
    waitFor: (
      pred: (m: Record<string, unknown>) => boolean,
      timeoutMs?: number,
    ) => Promise<Record<string, unknown>>;
  }>((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: Array<Record<string, unknown>> = [];
    const waiters: Array<{
      pred: (m: Record<string, unknown>) => boolean;
      resolve: (m: Record<string, unknown>) => void;
    }> = [];

    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(parsed)) {
          const w = waiters.splice(i, 1)[0];
          w.resolve(parsed);
        }
      }
    });

    const waitFor = (pred: (m: Record<string, unknown>) => boolean, timeoutMs = 5000) => {
      const existing = messages.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise<Record<string, unknown>>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('WS waitFor timeout')), timeoutMs);
        waiters.push({
          pred,
          resolve: (m) => {
            clearTimeout(timer);
            res(m);
          },
        });
      });
    };

    ws.once('open', () => resolve({ ws, messages, waitFor }));
    ws.once('error', reject);
  });
}

test('overhaul multiplayer: 6-category VehicleConfig sync, handbrake/nitro input validation, and authoritative race:recover cooldown', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-overhaul-mp-'));
  const tracksFile = path.join(tmpDir, 'tracks.json');
  const objectDir = path.join(tmpDir, 'object-storage', 'tracks');

  resetStoreCacheForTests({ dataDir: tmpDir, tracksFile, objectStorageDir: objectDir });

  const runtime = await createTurboDrifterApp({
    enableVite: false,
    enableModelWatcher: false,
    enableRaceLoop: true,
  });

  await new Promise<void>((resolve) => runtime.server.listen(0, '127.0.0.1', () => resolve()));
  const address = runtime.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  let client: Awaited<ReturnType<typeof connectWs>> | null = null;
  try {
    client = await connectWs(wsUrl);
    const welcome = await client.waitFor((m) => m.type === 'welcome');
    const playerId = String(welcome.playerId);

    // 1. Create room with customized 6-category vehicle config
    client.ws.send(
      JSON.stringify({
        type: 'room:create',
        name: 'TestPilot',
        car: {
          ...DEFAULT_CAR_CONFIG,
          modelId: 'bmw_m3_gtr_e46',
          primaryColor: '#1d4ed8',
          secondaryColor: '#f8fafc',
          accentColor: '#f97316',
          finish: 'metallic',
          rimColor: '#fbbf24',
          caliperColor: '#ef4444',
          tireStyle: 'yellow_letter',
          wing: 'gt_wing',
          bodyKit: 'gt_aero',
          decalPattern: 'dual_stripe',
          decalColor: '#ffffff',
          racingNumber: '46',
          headlightColor: '#38bdf8',
          underglowColor: '#22d3ee',
          underglowEnabled: true,
        },
      }),
    );

    const joined = await client.waitFor((m) => m.type === 'room:joined');
    const joinedRoom = joined.room as RoomSnapshot;
    const hostRacer = joinedRoom.racers.find((r) => r.id === playerId);
    assert.ok(hostRacer, 'host racer present in room:joined');
    assert.equal(hostRacer.car.finish, 'metallic');
    assert.equal(hostRacer.car.bodyKit, 'gt_aero');
    assert.equal(hostRacer.car.decalPattern, 'dual_stripe');
    assert.equal(hostRacer.car.racingNumber, '46');
    assert.equal(hostRacer.car.underglowEnabled, true);

    // Send update with invalid/script injection fields -> must sanitize cleanly
    client.ws.send(
      JSON.stringify({
        type: 'room:update_car',
        name: 'TestPilot',
        car: {
          ...hostRacer.car,
          primaryColor: 'javascript:alert(1)',
          racingNumber: '<script>99</script>',
          bodyKit: 'nonexistent_kit',
        },
      }),
    );
    const updatedState = await client.waitFor(
      (m) =>
        m.type === 'room:state' &&
        (m.room as RoomSnapshot).racers.some(
          (r) => r.id === playerId && r.car.bodyKit === 'stock',
        ),
    );
    const updatedRacer = (updatedState.room as RoomSnapshot).racers.find((r) => r.id === playerId)!;
    assert.match(updatedRacer.car.primaryColor, /^#[0-9a-fA-F]{6}$/);
    assert.equal(updatedRacer.car.bodyKit, 'stock');
    assert.equal(updatedRacer.car.racingNumber, '07');

    // 2. Start race and wait for countdown -> racing
    client.ws.send(JSON.stringify({ type: 'room:start' }));
    await client.waitFor(
      (m) => m.type === 'room:state' && (m.room as RoomSnapshot).status === 'racing',
      6000,
    );

    // 3. Send out-of-range / NaN inputs with throttle + nitro -> server must clamp cleanly and drain nitro
    client.ws.send(
      JSON.stringify({
        type: 'race:input',
        sequence: 1,
        input: {
          throttle: 99,
          brake: -5,
          steer: Number.NaN,
          dash: 0,
          handbrake: 0,
          nitro: 50,
        },
      }),
    );

    const drivingMsg = await client.waitFor((m) => {
      if (m.type !== 'room:state') return false;
      const snap = m.room as RoomSnapshot;
      const me = snap.racers.find((r) => r.id === playerId);
      return Boolean(me && me.speed > 8 && (me.nitro ?? 100) < 98);
    }, 3500);
    const drivingRacer = (drivingMsg.room as RoomSnapshot).racers.find((r) => r.id === playerId)!;
    assert.ok(Number.isFinite(drivingRacer.x) && Number.isFinite(drivingRacer.z));
    assert.ok(drivingRacer.speed > 8, 'vehicle accelerated under clamped input');
    assert.ok((drivingRacer.nitro ?? 100) < 98, 'authoritative nitro consumed');
    assert.ok((drivingRacer.rpm ?? 0) > 1500, 'authoritative RPM reported');

    // 4. Trigger authoritative manual recovery and verify server resets velocity & enforces cooldown
    client.ws.send(JSON.stringify({ type: 'race:recover' }));
    const recoveredMsg = await client.waitFor((m) => {
      if (m.type !== 'room:state') return false;
      const snap = m.room as RoomSnapshot;
      const me = snap.racers.find((r) => r.id === playerId);
      return Boolean(me && (me.recoveryCooldown ?? 0) > 2.5);
    }, 3000);
    const recoveredRacer = (recoveredMsg.room as RoomSnapshot).racers.find((r) => r.id === playerId)!;
    assert.ok(
      (recoveredRacer.recoveryCooldown ?? 0) > 2.5,
      `expected server-side recovery cooldown > 2.5s, got ${recoveredRacer.recoveryCooldown}`,
    );
    assert.ok(Math.abs(recoveredRacer.speed) < 3, 'recovered vehicle speed reset safely');
  } finally {
    if (client) {
      try {
        client.ws.close();
      } catch {
        // ignore
      }
    }
    await runtime.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
