import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createPgStoragePool } from './durable-pg-storage.mjs';
import { buildSlotKey, createTurnConcurrencyQueue, ensureTurnQueueSchema } from './turn-concurrency-queue.mjs';
import { createTurnRouteHandlers } from './turn-routes.mjs';
import { createSessionRouteHandler } from './session-routes.mjs';
import { runWithRequestContext } from './multitenant-context.mjs';

function makeClock(start = 1_700_000_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
  };
}

function makeFakePgPool() {
  const rows = new Map();
  let lockChain = Promise.resolve();
  const makeClient = () => {
    let releaseLock = null;
    return {
      async query(sql, params = []) {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        if (text === 'BEGIN') return { rows: [] };
        if (text.startsWith('SELECT pg_advisory_xact_lock')) {
          const prev = lockChain;
          lockChain = new Promise((resolve) => { releaseLock = resolve; });
          await prev;
          return { rows: [] };
        }
        if (text === 'COMMIT' || text === 'ROLLBACK') {
          releaseLock?.();
          releaseLock = null;
          return { rows: [] };
        }
        if (text.startsWith('DELETE FROM turn_queue_slots WHERE lease_expires_at <=')) {
          const cutoff = new Date(params[0]).getTime();
          const deleted = [];
          for (const [k, r] of rows.entries()) {
            if (new Date(r.lease_expires_at).getTime() <= cutoff) {
              deleted.push({ ...r });
              rows.delete(k);
            }
          }
          return { rows: deleted };
        }
        if (text.startsWith('SELECT 1 FROM turn_queue_slots WHERE tenant_key =')) {
          const [tenant_key, canvas_id, nowIso, turn_id, request_id] = params;
          const cutoff = new Date(nowIso).getTime();
          const found = [...rows.values()].some((r) => (
            r.tenant_key === tenant_key
            && r.canvas_id === canvas_id
            && r.status === 'queued'
            && new Date(r.lease_expires_at).getTime() > cutoff
            && ((turn_id && r.turn_id === turn_id) || (request_id && r.request_id === request_id))
          ));
          return { rows: found ? [{ '?column?': 1 }] : [] };
        }
        if (text.startsWith('DELETE FROM turn_queue_slots WHERE slot_key = ANY(')) {
          const keys = new Set(params[0]);
          for (const k of keys) rows.delete(k);
          return { rows: [] };
        }
        if (text.startsWith('DELETE FROM turn_queue_slots WHERE slot_key =')) {
          rows.delete(params[0]);
          return { rows: [] };
        }
        if (text.startsWith('DELETE FROM turn_queue_slots WHERE host_instance_id =')) {
          for (const [k, r] of rows.entries()) {
            if (r.host_instance_id === params[0]) rows.delete(k);
          }
          return { rows: [] };
        }
        if (text.startsWith('SELECT slot_key, host_instance_id')) {
          const list = [...rows.values()].sort((a, b) => {
            if (b.priority !== a.priority) return b.priority - a.priority;
            const ea = new Date(a.enqueued_at).getTime();
            const eb = new Date(b.enqueued_at).getTime();
            if (ea !== eb) return ea - eb;
            return a.slot_key.localeCompare(b.slot_key);
          });
          return { rows: list };
        }
        if (text.startsWith('INSERT INTO turn_queue_slots')) {
          const [slot_key, host_instance_id, tenant_key, canvas_id, session_id, turn_id, request_id, status, priority, enqueued_at, lease_expires_at] = params;
          if (!rows.has(slot_key)) {
            rows.set(slot_key, { slot_key, host_instance_id, tenant_key, canvas_id, session_id, turn_id, request_id, status, priority, enqueued_at, lease_expires_at });
          }
          return { rows: [] };
        }
        if (text.startsWith('UPDATE turn_queue_slots SET status =')) {
          const [slot_key, status, lease_expires_at] = params;
          const row = rows.get(slot_key);
          if (row) { row.status = status; row.lease_expires_at = lease_expires_at; }
          return { rows: [] };
        }
        if (text.startsWith('UPDATE turn_queue_slots SET lease_expires_at =')) {
          const [host_instance_id, lease_expires_at, slotKeys] = params;
          const allowed = Array.isArray(slotKeys) ? new Set(slotKeys) : null;
          for (const r of rows.values()) {
            if (r.host_instance_id === host_instance_id && (!allowed || allowed.has(r.slot_key))) {
              r.lease_expires_at = lease_expires_at;
            }
          }
          return { rows: [] };
        }
        throw new Error(`Unexpected SQL in fake pool: ${text}`);
      },
      release() {
        if (releaseLock) {
          releaseLock();
          releaseLock = null;
        }
      },
    };
  };
  return {
    rows,
    async connect() { return makeClient(); },
    async query(sql, params) {
      const c = makeClient();
      try { return await c.query(sql, params); } finally { c.release(); }
    },
  };
}

test('disabled queue passes through with zero overhead', async () => {
  const q = createTurnConcurrencyQueue({ enabled: false });
  assert.equal(q.enabled, false);
  const res = await q.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  assert.equal(res.status, 'running');
  assert.equal(res.queued, false);
  res.release();
});

test('per-tenant cap queues excess turns without blocking other tenants (no head-of-line blocking)', async () => {
  const clock = makeClock();
  const q = createTurnConcurrencyQueue({
    enabled: true,
    maxActiveGlobal: 4,
    maxActivePerTenant: 1,
    maxQueuedGlobal: 10,
    maxQueuedPerTenant: 3,
    maxLiveGlobal: 10,
    estimatedTurnSec: 12,
    now: clock.now,
  });

  const a1 = await q.admit({ tenantKey: 'A', canvasId: 'ca1', sessionId: 'sa1', turnId: 'ta1', requestId: 'ra1' });
  assert.equal(a1.status, 'running');

  const promoted = [];
  const a2 = await q.admit(
    { tenantKey: 'A', canvasId: 'ca2', sessionId: 'sa2', turnId: 'ta2', requestId: 'ra2' },
    { runPromoted: async (rec) => { promoted.push(rec.turnId); } },
  );
  assert.equal(a2.status, 'queued');
  assert.equal(a2.queue.position, 1);
  assert.equal(a2.queue.ahead, 0);

  // Tenant B must run immediately even though Tenant A's second turn is queued ahead of it.
  const b1 = await q.admit({ tenantKey: 'B', canvasId: 'cb1', sessionId: 'sb1', turnId: 'tb1', requestId: 'rb1' });
  assert.equal(b1.status, 'running');

  // Releasing A1 promotes A2.
  await q.release(a1.slotKey);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(promoted, ['ta2']);
  await q.dispose();
});

test('parked-tool slot release frees active compute slot and unpark re-enters without deadlock', async () => {
  const clock = makeClock();
  const q = createTurnConcurrencyQueue({
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 3,
    maxLiveGlobal: 3,
    now: clock.now,
  });

  const t1 = await q.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  assert.equal(t1.status, 'running');

  const events = [];
  const t2 = await q.admit(
    { tenantKey: 'u2', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' },
    { runPromoted: async () => { events.push('t2_promoted'); } },
  );
  assert.equal(t2.status, 'queued');
  assert.equal(q.stats().active, 1);
  assert.equal(q.stats().queued, 1);

  // Parking t1 (waiting for async image/video GPU job) immediately frees the active slot for t2.
  await q.markParked(t1.slotKey);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(events, ['t2_promoted']);
  assert.equal(q.stats().parked, 1);
  assert.equal(q.stats().active, 1);

  // Waking t1 must re-enter running immediately without re-queuing/deadlocking.
  await q.markUnparked(t1.slotKey);
  assert.equal(q.stats().parked, 0);
  assert.equal(q.stats().active, 2);

  await q.release(t1.slotKey);
  await q.release(t2.slotKey);
  assert.equal(q.stats().active, 0);
  await q.dispose();
});

test('queue_full, concurrency_limit_reached, and host_draining enforce hard rejections', async () => {
  const q = createTurnConcurrencyQueue({
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 1,
    maxQueuedGlobal: 2,
    maxQueuedPerTenant: 1,
    maxLiveGlobal: 2,
  });

  await q.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  await q.admit({ tenantKey: 'u1', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' });

  await assert.rejects(
    () => q.admit({ tenantKey: 'u1', canvasId: 'c3', sessionId: 's3', turnId: 't3', requestId: 'r3' }),
    (err) => err.status === 429 && err.reason === 'concurrency_limit_reached',
  );

  // u2 takes the second global queue slot.
  await q.admit({ tenantKey: 'u2', canvasId: 'c4', sessionId: 's4', turnId: 't4', requestId: 'r4' });
  await assert.rejects(
    () => q.admit({ tenantKey: 'u3', canvasId: 'c5', sessionId: 's5', turnId: 't5', requestId: 'r5' }),
    (err) => err.status === 429 && err.reason === 'queue_full',
  );

  q.beginDrain();
  await assert.rejects(
    () => q.admit({ tenantKey: 'u4', canvasId: 'c6', sessionId: 's6', turnId: 't6', requestId: 'r6' }),
    (err) => err.status === 503 && err.reason === 'host_draining',
  );
  await q.dispose();
});

test('cancel and timeout remove queued turns, update positions, and invoke callbacks', async () => {
  const q = createTurnConcurrencyQueue({
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 5,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 5,
    maxWaitMs: 80,
    estimatedTurnSec: 10,
  });
  const cancelled = [];
  const timedOut = [];
  const updates = [];

  const t1 = await q.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  const t2 = await q.admit(
    { tenantKey: 'u2', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' },
    {
      onCancel: async (rec) => { cancelled.push(rec.turnId); },
      onTimeout: async (rec, reason) => { timedOut.push([rec.turnId, reason]); },
    },
  );
  const t3 = await q.admit(
    { tenantKey: 'u3', canvasId: 'c3', sessionId: 's3', turnId: 't3', requestId: 'r3' },
    {
      onTimeout: async (rec, reason) => { timedOut.push([rec.turnId, reason]); },
    },
  );
  t3.record.listeners.add((ev) => updates.push(ev));
  assert.equal(t3.queue.position, 2);

  const cancelRes = await q.cancel({ canvasId: 'c2', sessionId: 's2', requestId: 'r2', tenantKey: 'u2' });
  assert.equal(cancelRes.cancelled, true);
  assert.deepEqual(cancelled, ['t2']);
  assert.ok(updates.some((ev) => ev.phase === 'queued' && ev.position === 1 && ev.ahead === 0));

  await new Promise((r) => setTimeout(r, 140));
  assert.deepEqual(timedOut, [['t3', 'queue_timeout']]);
  await q.release(t1.slotKey);
  await q.dispose();
});

test('PG-backed queue enforces cross-instance slots and reclaims expired leases', async () => {
  const clock = makeClock();
  const pool = makeFakePgPool();
  const hostA = createTurnConcurrencyQueue({
    pgPool: pool,
    hostInstanceId: 'host-a',
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 2,
    leaseTtlMs: 5_000,
    heartbeatIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    now: clock.now,
  });
  const hostB = createTurnConcurrencyQueue({
    pgPool: pool,
    hostInstanceId: 'host-b',
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 2,
    leaseTtlMs: 5_000,
    heartbeatIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    now: clock.now,
  });

  const a1 = await hostA.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  assert.equal(a1.status, 'running');

  const bPromoted = [];
  const b1 = await hostB.admit(
    { tenantKey: 'u2', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' },
    { runPromoted: async () => { bPromoted.push('t2'); } },
  );
  assert.equal(b1.status, 'queued');
  assert.equal(b1.queue.ahead, 0);

  // Expire host-a's lease (simulating crash) while host-b's lease stays live, then confirm host-b reclaims & promotes.
  pool.rows.get(a1.slotKey).lease_expires_at = new Date(clock.now() - 1_000).toISOString();
  await hostB.drain();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(bPromoted, ['t2']);

  await hostA.dispose();
  await hostB.dispose();
  assert.equal(pool.rows.size, 0);
});

test('HTTP routes stream queued lifecycle then seamless promotion to turn_end', async () => {
  const turnQueue = createTurnConcurrencyQueue({
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 2,
    maxWaitMs: 5_000,
    estimatedTurnSec: 5,
  });

  const entries = new Map();
  const histories = new Map();
  const completedTurns = [];
  const ensureEntry = (canvasId) => {
    const sid = `durable:00000000-0000-0000-0000-00000000000${canvasId.at(-1)}`;
    let entry = entries.get(canvasId);
    if (!entry) {
      entry = {
        canvasId,
        sessionId: sid,
        persistence: 'postgres',
        listeners: new Set(),
        parkedTools: [],
        pendingApprovals: [],
        livePlan: null,
        liveToolPreviews: [],
        lifecycle: null,
        turn: {},
        running: null,
        tenantKey: 'u1',
      };
      entries.set(canvasId, entry);
      histories.set(canvasId, { sessionId: sid, turns: [], active: null });
    }
    return entry;
  };

  const resolvers = new Map();
  const durable = {
    sessions: entries,
    ensureSession: async (c) => ensureEntry(c),
    ensureCurrentSession: async (c) => ensureEntry(c),
    historyOf: async (entry) => histories.get(entry.canvasId),
    history: async (c) => histories.get(c),
    hasSessionAsync: async () => true,
    recoverForRead: async () => ({ submission: null }),
    isEntryBusy: (entry) => Boolean(entry.running),
    busyState: async (c) => ({ entry: entries.get(c) || null, busy: Boolean(entries.get(c)?.running) }),
    submit: async (entry, payload, { onActiveCommitted, onSubmitted } = {}) => {
      onActiveCommitted?.();
      const sub = { id: payload.turnId, requestId: payload.requestId };
      onSubmitted?.(sub);
      return sub;
    },
  };

  const followDurable = (entry, sub) => {
    let resolveRun;
    entry.running = new Promise((resolve) => { resolveRun = resolve; });
    resolvers.set(entry.canvasId, () => {
      const rec = { turnId: sub.id, requestId: sub.requestId, reply: `ok:${sub.id}`, toolCalls: [], change: null, proposals: [], error: null, cancelled: false };
      histories.get(entry.canvasId).turns.push(rec);
      for (const l of entry.listeners || []) l({ type: 'text_delta', delta: `hi:${sub.id}` });
      resolveRun(rec);
    });
    entry.running.finally(() => {
      entry.running = null;
      const sk = entry.queueSlotKey;
      entry.queueSlotKey = null;
      if (sk) void turnQueue.release(sk);
    });
    return entry.running;
  };

  const ops = {
    opsRequest: async (method, urlPath) => {
      if (method === 'GET' && urlPath.startsWith('/assistant/runtime/turns/')) {
        const turnId = urlPath.split('/').pop();
        return { turnId, canvasId: turnId.startsWith('t1') ? 'c1' : turnId.startsWith('t2') ? 'c2' : 'c3', open: true, permissionMode: 'canvas', webMode: true };
      }
      if (method === 'POST' && urlPath.endsWith('/complete')) {
        completedTurns.push(urlPath);
        return { ok: true };
      }
      return {};
    },
  };

  const turnRoutes = createTurnRouteHandlers({
    durable,
    legacy: null,
    ops,
    turnQueue,
    currentId: async (c) => ensureEntry(c).sessionId,
    liveEntry: (c) => entries.get(c) || null,
    followDurable,
    waitForDurableProjection: async () => {},
    ensureDescriptorsLoaded: async () => {},
    syncExtensionsIfChanged: async () => {},
    getProviderReason: () => '',
    modelApi: 'openai-completions',
    modelId: 'm1',
    parkedHeartbeatMs: 60_000,
  });

  const sessionRoutes = createSessionRouteHandler({
    durable,
    legacy: null,
    ops,
    turnQueue,
    getExtensionHost: () => ({}),
    ensureDescriptorsLoaded: async () => {},
    syncExtensionsIfChanged: async () => {},
    liveEntry: (c) => entries.get(c) || null,
    isLiveEntryBusy: async (c) => Boolean(entries.get(c)?.running || turnQueue.findQueuedForCanvas(c)),
    ownsSession: async () => true,
    followDurable,
    getProviderReason: () => '',
    multiTenant: true,
    dataDir: '/tmp',
  });

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    await runWithRequestContext({ tenantKey: 'u1', runtimeAuth: null, opsForwardHeaders: {} }, async () => {
      if (await sessionRoutes(req, res, url, 'u1')) return;
      if (req.method === 'POST' && url.pathname === '/turns') { await turnRoutes.handleTurnsRoute(req, res); return; }
      if (req.method === 'GET' && url.pathname === '/turns/stream') { await turnRoutes.handleTurnStreamRoute(url, res); return; }
      if (req.method === 'GET' && url.pathname === '/history') { await turnRoutes.handleHistoryRoute(url, res); return; }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    // 1. Submit c1 (runs immediately).
    const r1 = await fetch(`${base}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId: 'c1', turnId: 't1', requestId: 'req1', message: 'hello' }) }).then((r) => r.json());
    assert.equal(r1.status, 'running');

    // 2. Submit c2 (queued!).
    const r2 = await fetch(`${base}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId: 'c2', turnId: 't2', requestId: 'req2', message: 'world' }) }).then((r) => r.json());
    assert.equal(r2.status, 'queued');
    assert.equal(r2.queue.position, 1);

    // 3. Submit c3 (queued at pos 2) and cancel while queued.
    const r3 = await fetch(`${base}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId: 'c3', turnId: 't3', requestId: 'req3', message: 'cancel-me' }) }).then((r) => r.json());
    assert.equal(r3.status, 'queued');
    assert.equal(r3.queue.position, 2);

    const summary = await fetch(`${base}/active-summary`).then((r) => r.json());
    assert.ok(summary.sessions.some((s) => s.canvasId === 'c2' && s.phase === 'queued'));

    const hist2 = await fetch(`${base}/history?canvasId=c2&requestId=req2`).then((r) => r.json());
    assert.equal(hist2.active?.lifecycle?.phase, 'queued');
    assert.equal(hist2.requestStatus, 'running');

    const cancel3 = await fetch(`${base}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId: 'c3', sessionId: r3.sessionId, requestId: 'req3' }) }).then((r) => r.json());
    assert.equal(cancel3.state, 'stopped');
    assert.ok(completedTurns.some((p) => p.includes('/t3/complete')));

    // 4. Open NDJSON stream for queued c2, then finish c1 and finish promoted c2.
    const streamRes = await fetch(`${base}/turns/stream?canvasId=c2&turnId=t2&requestId=req2`);
    const readAll = streamRes.text();
    await new Promise((r) => setTimeout(r, 20));
    resolvers.get('c1')();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(resolvers.has('c2'), 'c2 should be promoted and running');
    resolvers.get('c2')();
    const lines = (await readAll).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines.some((ev) => ev.type === 'lifecycle' && ev.phase === 'queued'));
    assert.ok(lines.some((ev) => ev.type === 'text_delta' && ev.delta === 'hi:t2'));
    assert.equal(lines.filter((ev) => ev.type === 'turn_end').length, 1);
  } finally {
    await turnQueue.dispose();
    srv.close();
  }
});

test('real PostgreSQL schema, UTF-8 slot_key, park/unpark race serialization, and cross-instance drain', async (t) => {
  const candidates = ['/opt/homebrew/bin', '/usr/local/bin'];
  const findBin = (name) => candidates.map((d) => path.join(d, name)).find((p) => fs.existsSync(p)) || null;
  const initdbBin = findBin('initdb');
  const pgCtlBin = findBin('pg_ctl');
  if (!initdbBin || !pgCtlBin) {
    t.skip('PostgreSQL binaries unavailable');
    return;
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-queue-pg-'));
  const dataDir = path.join(scratch, 'pgdata');
  const sockDir = path.join(scratch, 'sock');
  const logFile = path.join(scratch, 'pg.log');
  fs.mkdirSync(sockDir, { recursive: true });
  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close((err) => (err ? reject(err) : resolve(p)));
    });
  });
  execFileSync(initdbBin, ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8'], { stdio: 'ignore' });
  execFileSync(pgCtlBin, ['-D', dataDir, '-l', logFile, '-o', `-h 127.0.0.1 -p ${port} -k ${sockDir}`, 'start'], { stdio: 'ignore' });
  const pool = createPgStoragePool(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 8 });
  try {
    await ensureTurnQueueSchema(pool);
    const key = buildSlotKey('tenant:1', 'canvas:1', 'req:1');
    assert.ok(!key.includes('\0'), 'slot_key must not contain NUL bytes for PostgreSQL TEXT');

    const hostA = createTurnConcurrencyQueue({
      pgPool: pool,
      hostInstanceId: 'pg-host-a',
      enabled: true,
      maxActiveGlobal: 1,
      maxActivePerTenant: 2,
      maxQueuedGlobal: 5,
      maxQueuedPerTenant: 2,
      maxLiveGlobal: 4,
      heartbeatIntervalMs: 60_000,
      pollIntervalMs: 60_000,
    });
    const hostB = createTurnConcurrencyQueue({
      pgPool: pool,
      hostInstanceId: 'pg-host-b',
      enabled: true,
      maxActiveGlobal: 1,
      maxActivePerTenant: 2,
      maxQueuedGlobal: 5,
      maxQueuedPerTenant: 2,
      maxLiveGlobal: 4,
      heartbeatIntervalMs: 60_000,
      pollIntervalMs: 60_000,
    });
    const promoted = [];
    const a1 = await hostA.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
    assert.equal(a1.status, 'running');
    const b1 = await hostB.admit(
      { tenantKey: 'u2', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' },
      { runPromoted: async () => { promoted.push('t2'); } },
    );
    assert.equal(b1.status, 'queued');

    // Concurrent park -> unpark -> park must serialize cleanly and end in parked.
    await Promise.all([
      hostA.markParked(a1.slotKey),
      hostA.markUnparked(a1.slotKey),
      hostA.markParked(a1.slotKey),
    ]);
    await hostB.drain();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(promoted, ['t2']);

    await hostA.markUnparked(a1.slotKey);
    const dbRow = await pool.query('SELECT status FROM turn_queue_slots WHERE slot_key = $1', [a1.slotKey]);
    assert.equal(dbRow.rows[0]?.status, 'running');

    await hostA.dispose();
    await hostB.dispose();
    const left = await pool.query('SELECT COUNT(*)::int AS n FROM turn_queue_slots');
    assert.equal(left.rows[0].n, 0);
  } finally {
    await pool.end().catch(() => {});
    try { execFileSync(pgCtlBin, ['-D', dataDir, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); } catch {}
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('in-memory mode never silently drops active or queued turns past lease TTL', async () => {
  const clock = makeClock();
  const q = createTurnConcurrencyQueue({
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 3,
    maxQueuedPerTenant: 2,
    leaseTtlMs: 5_000,
    maxWaitMs: 0,
    now: clock.now,
  });
  const promoted = [];
  const t1 = await q.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  const t2 = await q.admit(
    { tenantKey: 'u2', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' },
    { runPromoted: async () => { promoted.push('t2'); } },
  );
  assert.equal(t2.status, 'queued');
  clock.advance(60_000);
  await q.drain();
  assert.equal(q.stats().active, 1);
  assert.equal(q.stats().queued, 1);
  assert.deepEqual(promoted, []);
  await q.release(t1.slotKey);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(promoted, ['t2']);
  await q.dispose();
});

test('cross-instance global FIFO reserves freed slot for earlier remote waiter', async () => {
  const clock = makeClock();
  const pool = makeFakePgPool();
  const hostA = createTurnConcurrencyQueue({ pgPool: pool, hostInstanceId: 'A', enabled: true, maxActiveGlobal: 1, maxActivePerTenant: 2, maxQueuedGlobal: 5, maxQueuedPerTenant: 2, heartbeatIntervalMs: 60_000, pollIntervalMs: 60_000, now: clock.now });
  const hostB = createTurnConcurrencyQueue({ pgPool: pool, hostInstanceId: 'B', enabled: true, maxActiveGlobal: 1, maxActivePerTenant: 2, maxQueuedGlobal: 5, maxQueuedPerTenant: 2, heartbeatIntervalMs: 60_000, pollIntervalMs: 60_000, now: clock.now });

  const order = [];
  const r0 = await hostA.admit({ tenantKey: 'u0', canvasId: 'c0', sessionId: 's0', turnId: 't0', requestId: 'r0' });
  clock.advance(10);
  await hostA.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' }, { runPromoted: async () => { order.push('A:t1'); } });
  clock.advance(10);
  await hostB.admit({ tenantKey: 'u2', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' }, { runPromoted: async () => { order.push('B:t2'); } });

  // Delete r0 directly so hostB drains first; hostB must NOT jump ahead of hostA's earlier eligible t1!
  pool.rows.delete(r0.slotKey);
  await hostB.drain();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, []);

  await hostA.drain();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, ['A:t1']);

  await hostA.dispose();
  await hostB.dispose();
});

test('maxLivePerTenant and heartbeat owned-key filtering prevent leaks and unbounded parking', async () => {
  const clock = makeClock();
  const basePool = makeFakePgPool();
  let failDelete = false;
  const pool = {
    rows: basePool.rows,
    async connect() {
      const c = await basePool.connect();
      return {
        async query(sql, params) {
          if (failDelete && String(sql).startsWith('DELETE FROM turn_queue_slots WHERE slot_key =')) {
            throw new Error('transient pg delete error');
          }
          return c.query(sql, params);
        },
        release: () => c.release(),
      };
    },
    query: (sql, params) => basePool.query(sql, params),
  };

  const q = createTurnConcurrencyQueue({
    pgPool: pool,
    hostInstanceId: 'h1',
    enabled: true,
    maxActiveGlobal: 5,
    maxActivePerTenant: 1,
    maxLiveGlobal: 5,
    maxLivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 2,
    leaseTtlMs: 5_000,
    heartbeatIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    now: clock.now,
  });

  const t1 = await q.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  await q.markParked(t1.slotKey);
  const t2 = await q.admit({ tenantKey: 'u1', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' });
  assert.equal(t2.status, 'running');
  await q.markParked(t2.slotKey);
  // Third turn for u1 must queue because maxLivePerTenant=2 is reached even though both are parked.
  const t3 = await q.admit({ tenantKey: 'u1', canvasId: 'c3', sessionId: 's3', turnId: 't3', requestId: 'r3' });
  assert.equal(t3.status, 'queued');

  // Simulate transient DELETE failure on release(t1): heartbeat must NOT renew t1, and must retry deleting it!
  failDelete = true;
  await q.release(t1.slotKey);
  assert.ok(pool.rows.has(t1.slotKey));
  const t2Before = pool.rows.get(t2.slotKey).lease_expires_at;
  clock.advance(2_000);
  await q.runHeartbeatTick();
  assert.ok(pool.rows.has(t2.slotKey));
  assert.notEqual(pool.rows.get(t2.slotKey).lease_expires_at, t2Before, 'live owned slot must be renewed');
  assert.equal(pool.rows.has(t1.slotKey), false, 'failed release must be deleted by heartbeat retry');
  await q.dispose();
});

test('promoted turn exits queued lookups, duplicate POST returns running, and late stream attaches cleanly', async () => {
  const turnQueue = createTurnConcurrencyQueue({
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 2,
    maxWaitMs: 5_000,
    estimatedTurnSec: 5,
  });

  const entries = new Map();
  const histories = new Map();
  const ensureEntry = (canvasId) => {
    const sid = `durable:00000000-0000-0000-0000-00000000001${canvasId.at(-1)}`;
    let entry = entries.get(canvasId);
    if (!entry) {
      entry = {
        canvasId,
        sessionId: sid,
        persistence: 'postgres',
        listeners: new Set(),
        parkedTools: [],
        pendingApprovals: [],
        livePlan: null,
        liveToolPreviews: [],
        lifecycle: null,
        turn: {},
        running: null,
        tenantKey: 'u1',
      };
      entries.set(canvasId, entry);
      histories.set(canvasId, { sessionId: sid, turns: [], active: null });
    }
    return entry;
  };
  const resolvers = new Map();
  const durable = {
    sessions: entries,
    ensureSession: async (c) => ensureEntry(c),
    ensureCurrentSession: async (c) => ensureEntry(c),
    activateSession: async (c) => ensureEntry(c),
    historyOf: async (entry) => histories.get(entry.canvasId),
    history: async (c) => histories.get(c),
    hasSessionAsync: async () => true,
    recoverForRead: async () => ({ submission: null }),
    isEntryBusy: (entry) => Boolean(entry.running),
    busyState: async (c) => ({ entry: entries.get(c) || null, busy: Boolean(entries.get(c)?.running) }),
    submit: async (entry, payload, { onActiveCommitted, onSubmitted } = {}) => {
      onActiveCommitted?.();
      const sub = { id: payload.turnId, requestId: payload.requestId };
      histories.get(entry.canvasId).active = { turnId: payload.turnId, requestId: payload.requestId };
      onSubmitted?.(sub);
      return sub;
    },
  };
  const followDurable = (entry, sub) => {
    let resolveRun;
    entry.running = new Promise((resolve) => { resolveRun = resolve; });
    resolvers.set(entry.canvasId, () => {
      const rec = { turnId: sub.id, requestId: sub.requestId, reply: `done:${sub.id}`, toolCalls: [], change: null, proposals: [], error: null, cancelled: false };
      const hist = histories.get(entry.canvasId);
      hist.active = null;
      hist.turns.push(rec);
      for (const l of entry.listeners || []) l({ type: 'text_delta', delta: `late:${sub.id}` });
      resolveRun(rec);
    });
    entry.running.finally(() => {
      entry.running = null;
      const sk = entry.queueSlotKey;
      entry.queueSlotKey = null;
      if (sk) void turnQueue.release(sk);
    });
    return entry.running;
  };
  const ops = {
    opsRequest: async (method, urlPath) => {
      if (method === 'GET' && urlPath.startsWith('/assistant/runtime/turns/')) {
        const turnId = urlPath.split('/').pop();
        return { turnId, canvasId: turnId === 't1' ? 'c1' : 'c2', open: true, permissionMode: 'canvas', webMode: true };
      }
      return {};
    },
  };
  const turnRoutes = createTurnRouteHandlers({
    durable,
    legacy: null,
    ops,
    turnQueue,
    currentId: async (c) => ensureEntry(c).sessionId,
    liveEntry: (c) => entries.get(c) || null,
    followDurable,
    waitForDurableProjection: async () => {},
    ensureDescriptorsLoaded: async () => {},
    syncExtensionsIfChanged: async () => {},
    getProviderReason: () => '',
    modelApi: 'openai-completions',
    modelId: 'm1',
    parkedHeartbeatMs: 60_000,
  });
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    await runWithRequestContext({ tenantKey: 'u1', runtimeAuth: null, opsForwardHeaders: {} }, async () => {
      if (req.method === 'POST' && url.pathname === '/turns') { await turnRoutes.handleTurnsRoute(req, res); return; }
      if (req.method === 'GET' && url.pathname === '/turns/stream') { await turnRoutes.handleTurnStreamRoute(url, res); return; }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await fetch(`${base}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId: 'c1', turnId: 't1', requestId: 'r1', message: 'a' }) });
    const queued = await fetch(`${base}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId: 'c2', turnId: 't2', requestId: 'r2', message: 'b' }) }).then((r) => r.json());
    assert.equal(queued.status, 'queued');

    // Finish c1 so c2 promotes and submits.
    resolvers.get('c1')();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(resolvers.has('c2'));
    assert.equal(turnQueue.findQueuedByTurn('c2', 't2', 'r2', 'u1'), null);

    // Duplicate POST for promoted t2 must report running, NOT queued.
    const dup = await fetch(`${base}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId: 'c2', turnId: 't2', requestId: 'r2', message: 'b' }) }).then((r) => r.json());
    assert.equal(dup.status, 'running');

    // Late stream observer opened AFTER promotion must receive text_delta + turn_end.
    const streamRes = await fetch(`${base}/turns/stream?canvasId=c2&turnId=t2&requestId=r2`);
    const readAll = streamRes.text();
    await new Promise((r) => setTimeout(r, 20));
    resolvers.get('c2')();
    const lines = (await readAll).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines.some((ev) => ev.type === 'text_delta' && ev.delta === 'late:t2'));
    assert.equal(lines.filter((ev) => ev.type === 'turn_end').length, 1);
  } finally {
    await turnQueue.dispose();
    srv.close();
  }
});

test('cross-instance same-canvas exclusivity blocks duplicate admit and serializes drain', async () => {
  const clock = makeClock();
  const pool = makeFakePgPool();
  const hostA = createTurnConcurrencyQueue({ pgPool: pool, hostInstanceId: 'A', enabled: true, maxActiveGlobal: 3, maxActivePerTenant: 3, maxQueuedGlobal: 5, maxQueuedPerTenant: 5, heartbeatIntervalMs: 60_000, pollIntervalMs: 60_000, now: clock.now });
  const hostB = createTurnConcurrencyQueue({ pgPool: pool, hostInstanceId: 'B', enabled: true, maxActiveGlobal: 3, maxActivePerTenant: 3, maxQueuedGlobal: 5, maxQueuedPerTenant: 5, heartbeatIntervalMs: 60_000, pollIntervalMs: 60_000, now: clock.now });

  const a1 = await hostA.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  assert.equal(a1.status, 'running');
  await assert.rejects(
    () => hostB.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't2', requestId: 'r2' }),
    (err) => err.status === 409 && err.reason === 'session_busy',
  );
  await hostA.release(a1.slotKey);

  // Even if two queued rows for the same canvas somehow exist in PG while 2 slots are free,
  // drain() promotes only one at a time.
  const b1 = await hostA.admit({ tenantKey: 'u8', canvasId: 'c8', sessionId: 's8', turnId: 't8', requestId: 'r8' });
  const b2 = await hostA.admit({ tenantKey: 'u9', canvasId: 'c9', sessionId: 's9', turnId: 't9', requestId: 'r9' });
  const b3 = await hostA.admit({ tenantKey: 'u7', canvasId: 'c7', sessionId: 's7', turnId: 't7', requestId: 'r7' });
  const order = [];
  const p1 = await hostA.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 'q1', requestId: 'rq1' }, { runPromoted: async () => { order.push('q1'); } });
  assert.equal(p1.status, 'queued');
  const p2Key = buildSlotKey('u1', 'c1', 'rq2');
  pool.rows.set(p2Key, {
    slot_key: p2Key,
    host_instance_id: 'B',
    tenant_key: 'u1',
    canvas_id: 'c1',
    session_id: 's1',
    turn_id: 'q2',
    request_id: 'rq2',
    status: 'queued',
    priority: 0,
    enqueued_at: new Date(clock.now() + 100).toISOString(),
    lease_expires_at: new Date(clock.now() + 60_000).toISOString(),
  });
  // Free 2 slots so both rows would promote without canvas exclusivity.
  pool.rows.delete(b1.slotKey);
  pool.rows.delete(b2.slotKey);
  await hostA.drain();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, ['q1']);
  assert.equal(pool.rows.get(p1.slotKey).status, 'running');
  assert.equal(pool.rows.get(p2Key).status, 'queued');
  await hostA.release(b3.slotKey);

  await hostB.drain();
  assert.equal(pool.rows.get(p2Key).status, 'queued', 'second same-canvas row must stay queued while first is running');
  await hostA.dispose();
  await hostB.dispose();
});

test('crashed host queued reaper invokes callback and cross-host stream distinguishes live vs reaped', async () => {
  const clock = makeClock();
  const pool = makeFakePgPool();
  const reaped = [];
  const hostA = createTurnConcurrencyQueue({
    pgPool: pool,
    hostInstanceId: 'A',
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 2,
    leaseTtlMs: 5_000,
    heartbeatIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    now: clock.now,
  });
  const hostB = createTurnConcurrencyQueue({
    pgPool: pool,
    hostInstanceId: 'B',
    enabled: true,
    maxActiveGlobal: 1,
    maxActivePerTenant: 2,
    maxQueuedGlobal: 5,
    maxQueuedPerTenant: 2,
    leaseTtlMs: 5_000,
    heartbeatIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    onReapedQueued: (rows) => { reaped.push(...rows); },
    now: clock.now,
  });

  await hostA.admit({ tenantKey: 'u1', canvasId: 'c1', sessionId: 's1', turnId: 't1', requestId: 'r1' });
  const q2 = await hostA.admit({ tenantKey: 'u1', canvasId: 'c2', sessionId: 's2', turnId: 't2', requestId: 'r2' });
  assert.equal(q2.status, 'queued');

  // Wire minimal turn-routes on hostB to test cross-host GET /turns/stream behavior.
  const turnRoutesB = createTurnRouteHandlers({
    durable: { hasSessionAsync: async () => false, hasSession: () => false },
    legacy: null,
    ops: { opsRequest: async () => ({}) },
    turnQueue: hostB,
    currentId: async () => '',
    liveEntry: () => null,
    followDurable: () => null,
    waitForDurableProjection: async () => {},
    ensureDescriptorsLoaded: async () => {},
    syncExtensionsIfChanged: async () => {},
    getProviderReason: () => '',
    modelApi: 'openai-completions',
    modelId: 'm1',
    parkedHeartbeatMs: 60_000,
  });
  const srvB = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    await runWithRequestContext({ tenantKey: 'u1', runtimeAuth: null, opsForwardHeaders: {} }, async () => {
      if (req.method === 'GET' && url.pathname === '/turns/stream') { await turnRoutesB.handleTurnStreamRoute(url, res); return; }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srvB.listen(0, '127.0.0.1', r));
  const baseB = `http://127.0.0.1:${srvB.address().port}`;
  try {
    // While hostA's lease is live, hostB returns 503 queued_on_other_host.
    assert.equal(await hostB.hasRemoteLiveQueued({ tenantKey: 'u1', canvasId: 'c2', turnId: 't2', requestId: 'r2' }), true);
    const liveRes = await fetch(`${baseB}/turns/stream?canvasId=c2&turnId=t2&requestId=r2`);
    assert.equal(liveRes.status, 503);
    assert.equal((await liveRes.json()).reason, 'queued_on_other_host');

    // Expire hostA's queued row (simulate host crash); hostB reaps it on next tx and returns 404 turn_not_found.
    clock.advance(6_000);
    await hostB.admit({ tenantKey: 'u2', canvasId: 'c9', sessionId: 's9', turnId: 't9', requestId: 'r9' });
    assert.ok(reaped.some((r) => r.turnId === 't2' && r.hostInstanceId === 'A'));
    assert.equal(await hostB.hasRemoteLiveQueued({ tenantKey: 'u1', canvasId: 'c2', turnId: 't2', requestId: 'r2' }), false);
    const goneRes = await fetch(`${baseB}/turns/stream?canvasId=c2&turnId=t2&requestId=r2`);
    assert.equal(goneRes.status, 404);
    assert.equal((await goneRes.json()).reason, 'turn_not_found');
  } finally {
    await hostA.dispose();
    await hostB.dispose();
    srvB.close();
  }
});
