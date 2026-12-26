// Durable multi-tenant turn concurrency limiter, parked-tool slot release, and PG-backed FIFO queue.
// Uses PostgreSQL (`turn_queue_slots`) with an advisory xact lock when pgPool is provided, and mirrors
// the exact same state machine in memory for unit tests and single-node deployments.
const QUEUE_ADVISORY_LOCK_KEY = 73219482;
const QUEUE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS turn_queue_slots (
    slot_key TEXT PRIMARY KEY,
    host_instance_id TEXT NOT NULL,
    tenant_key TEXT NOT NULL,
    canvas_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'parked')),
    priority INTEGER NOT NULL DEFAULT 0,
    enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_expires_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS turn_queue_slots_by_status
    ON turn_queue_slots (status, priority DESC, enqueued_at ASC, slot_key ASC)`,
  `CREATE INDEX IF NOT EXISTS turn_queue_slots_by_tenant
    ON turn_queue_slots (tenant_key, status)`,
  `CREATE INDEX IF NOT EXISTS turn_queue_slots_by_lease
    ON turn_queue_slots (lease_expires_at)`,
];

const queueSchemaReadyByPool = new WeakMap();

export async function ensureTurnQueueSchema(pool) {
  if (!pool) return;
  let pending = queueSchemaReadyByPool.get(pool);
  if (!pending) {
    pending = (async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [QUEUE_ADVISORY_LOCK_KEY]);
        for (const stmt of QUEUE_SCHEMA_STATEMENTS) {
          await client.query(stmt);
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        queueSchemaReadyByPool.delete(pool);
        throw err;
      } finally {
        client.release();
      }
    })();
    queueSchemaReadyByPool.set(pool, pending);
  }
  return pending;
}

const positiveInt = (value, fallback = 0) => {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : fallback;
};

export function buildSlotKey(tenantKey, canvasId, requestId) {
  return JSON.stringify([String(tenantKey || '').trim(), String(canvasId || '').trim(), String(requestId || '').trim()]);
}

export function createTurnConcurrencyQueue({
  pgPool = null,
  hostInstanceId = 'local',
  enabled = false,
  maxActiveGlobal = 0,
  maxActivePerTenant = 0,
  maxQueuedGlobal = 0,
  maxQueuedPerTenant = 0,
  maxLiveGlobal = 0,
  maxLivePerTenant = 0,
  maxWaitMs = 180_000,
  estimatedTurnSec = 15,
  leaseTtlMs = 35_000,
  heartbeatIntervalMs = 10_000,
  pollIntervalMs = 1_500,
  onReapedQueued = null,
  now = () => Date.now(),
} = {}) {
  const cfg = {
    enabled: Boolean(enabled),
    maxActiveGlobal: positiveInt(maxActiveGlobal, 0),
    maxActivePerTenant: positiveInt(maxActivePerTenant, 0),
    maxQueuedGlobal: positiveInt(maxQueuedGlobal, 0),
    maxQueuedPerTenant: positiveInt(maxQueuedPerTenant, 0),
    maxLiveGlobal: positiveInt(maxLiveGlobal, 0),
    maxLivePerTenant: positiveInt(maxLivePerTenant, 0),
    maxWaitMs: positiveInt(maxWaitMs, 180_000),
    estimatedTurnSec: Math.max(1, positiveInt(estimatedTurnSec, 15)),
    leaseTtlMs: Math.max(1_000, positiveInt(leaseTtlMs, 35_000)),
    heartbeatIntervalMs: Math.max(200, positiveInt(heartbeatIntervalMs, 10_000)),
    pollIntervalMs: Math.max(100, positiveInt(pollIntervalMs, 1_500)),
  };

  const hasLimits = cfg.enabled && (
    cfg.maxActiveGlobal > 0
    || cfg.maxActivePerTenant > 0
    || cfg.maxLiveGlobal > 0
    || cfg.maxLivePerTenant > 0
  );

  // Local mirrors for fast /health reads, stream handoff, and in-memory mode.
  // Capacity invariant: parked turns release their active-compute admission slot so other
  // turns can run, and markUnparked intentionally re-enters `running` without re-queuing
  // (preventing wake-up deadlocks), strictly bounded by maxLiveGlobal / maxLivePerTenant.
  const localSlots = new Map();
  const queuedRecords = new Map();
  const promotingRecords = new Map();
  const pendingReleases = new Set();
  const slotOpChains = new Map();
  let draining = false;
  let disposed = false;
  let seqCounter = 0;
  let memLock = Promise.resolve();
  let heartbeatTimer = null;
  let pollTimer = null;
  let drainInFlight = null;

  const fail = (status, reason) => Object.assign(new Error(reason), { status, reason });

  const makeLifecycle = (position, ahead, estimatedWaitSec) => ({
    type: 'lifecycle',
    phase: 'queued',
    position,
    ahead,
    estimatedWaitSec,
  });

  const estimateWaitSec = (ahead) => {
    const activeCap = Math.max(1, cfg.maxActiveGlobal || cfg.maxActivePerTenant || 1);
    const waves = Math.max(1, Math.ceil((ahead + 1) / activeCap));
    return waves * cfg.estimatedTurnSec;
  };

  const computeQueueMeta = (orderedQueued, targetSlotKey) => {
    const idx = orderedQueued.findIndex((row) => row.slotKey === targetSlotKey);
    const ahead = idx >= 0 ? idx : orderedQueued.length;
    const position = ahead + 1;
    return {
      position,
      ahead,
      estimatedWaitSec: estimateWaitSec(ahead),
    };
  };

  const sortQueuedRows = (rows) => rows.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (a.enqueuedAt !== b.enqueuedAt) return a.enqueuedAt - b.enqueuedAt;
    if ((a.seq ?? 0) !== (b.seq ?? 0)) return (a.seq ?? 0) - (b.seq ?? 0);
    return String(a.slotKey).localeCompare(String(b.slotKey));
  });

  const tallyRows = (rows, tenantKey) => {
    let globalRunning = 0;
    let globalParked = 0;
    let globalQueued = 0;
    let tenantRunning = 0;
    let tenantParked = 0;
    let tenantQueued = 0;
    const queuedRows = [];
    for (const row of rows) {
      if (row.status === 'running') {
        globalRunning += 1;
        if (row.tenantKey === tenantKey) tenantRunning += 1;
      } else if (row.status === 'parked') {
        globalParked += 1;
        if (row.tenantKey === tenantKey) tenantParked += 1;
      } else if (row.status === 'queued') {
        globalQueued += 1;
        if (row.tenantKey === tenantKey) tenantQueued += 1;
        queuedRows.push(row);
      }
    }
    sortQueuedRows(queuedRows);
    return { globalRunning, globalParked, globalQueued, tenantRunning, tenantParked, tenantQueued, queuedRows };
  };

  const countByTenant = (rows) => {
    const running = new Map();
    const live = new Map();
    for (const row of rows) {
      if (row.status === 'running') {
        running.set(row.tenantKey, (running.get(row.tenantKey) || 0) + 1);
        live.set(row.tenantKey, (live.get(row.tenantKey) || 0) + 1);
      } else if (row.status === 'parked') {
        live.set(row.tenantKey, (live.get(row.tenantKey) || 0) + 1);
      }
    }
    return { running, live };
  };

  const canRunNow = (counts, tenantKey) => {
    if (cfg.maxActiveGlobal > 0 && counts.globalRunning >= cfg.maxActiveGlobal) return false;
    if (cfg.maxActivePerTenant > 0 && counts.tenantRunning >= cfg.maxActivePerTenant) return false;
    if (cfg.maxLiveGlobal > 0 && (counts.globalRunning + counts.globalParked) >= cfg.maxLiveGlobal) return false;
    if (cfg.maxLivePerTenant > 0 && (counts.tenantRunning + counts.tenantParked) >= cfg.maxLivePerTenant) return false;
    return true;
  };

  const hasEarlierEligibleWaiter = (rows, tenantKey) => {
    const { running, live } = countByTenant(rows);
    for (const row of rows) {
      if (row.status !== 'queued') continue;
      if (row.tenantKey === tenantKey) return true;
      const tRun = running.get(row.tenantKey) || 0;
      const tLive = live.get(row.tenantKey) || 0;
      const tenantOk = (cfg.maxActivePerTenant === 0 || tRun < cfg.maxActivePerTenant)
        && (cfg.maxLivePerTenant === 0 || tLive < cfg.maxLivePerTenant);
      if (tenantOk) {
        return true;
      }
    }
    return false;
  };

  const emitLifecycle = (record, queue) => {
    if (!record || record.terminalSent) return;
    const prev = record.lifecycle;
    const next = makeLifecycle(queue.position, queue.ahead, queue.estimatedWaitSec);
    record.queue = queue;
    record.lifecycle = next;
    const changed = !prev
      || prev.position !== next.position
      || prev.ahead !== next.ahead
      || prev.estimatedWaitSec !== next.estimatedWaitSec;
    if (!changed) return;
    for (const listener of record.listeners) {
      try { listener(next); } catch { /* listener errors must never block queue */ }
    }
  };

  const clearRecordTimer = (record) => {
    if (record?.timer) {
      clearTimeout(record.timer);
      record.timer = null;
    }
  };

  const ensurePollTimer = () => {
    if (!pgPool || disposed) return;
    if (queuedRecords.size > 0 && !pollTimer) {
      pollTimer = setInterval(() => {
        if (queuedRecords.size === 0 || disposed) {
          clearInterval(pollTimer);
          pollTimer = null;
          return;
        }
        void drain();
      }, cfg.pollIntervalMs);
      pollTimer.unref?.();
    } else if (queuedRecords.size === 0 && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  async function runHeartbeatTick() {
    if (!pgPool || disposed) return;
    if (pendingReleases.size > 0) {
      const toDelete = [...pendingReleases];
      try {
        await pgPool.query('DELETE FROM turn_queue_slots WHERE slot_key = ANY($1::text[])', [toDelete]);
        for (const k of toDelete) pendingReleases.delete(k);
      } catch {
        // Retry on next heartbeat tick; orphaned keys are excluded from renewal below.
      }
    }
    const ownedKeys = [...new Set([
      ...localSlots.keys(),
      ...queuedRecords.keys(),
      ...promotingRecords.keys(),
    ])];
    if (ownedKeys.length === 0) return;
    const expiresAt = new Date(now() + cfg.leaseTtlMs).toISOString();
    await pgPool.query(
      'UPDATE turn_queue_slots SET lease_expires_at = $2, updated_at = NOW() WHERE host_instance_id = $1 AND slot_key = ANY($3::text[])',
      [hostInstanceId, expiresAt, ownedKeys],
    ).catch(() => {});
  }

  const ensureHeartbeat = () => {
    if (!pgPool || !hasLimits || disposed || heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      void runHeartbeatTick();
    }, cfg.heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  };

  async function withStateTx(fn) {
    if (pgPool) {
      const client = await pgPool.connect();
      let reapedQueued = [];
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [QUEUE_ADVISORY_LOCK_KEY]);
        const currentTime = now();
        const reapedRes = await client.query(
          `DELETE FROM turn_queue_slots
            WHERE lease_expires_at <= $1
            RETURNING slot_key, host_instance_id, tenant_key, canvas_id, session_id, turn_id, request_id, status`,
          [new Date(currentTime).toISOString()],
        );
        reapedQueued = (reapedRes.rows || [])
          .filter((r) => r.status === 'queued')
          .map((r) => ({
            slotKey: r.slot_key,
            hostInstanceId: r.host_instance_id,
            tenantKey: r.tenant_key,
            canvasId: r.canvas_id,
            sessionId: r.session_id,
            turnId: r.turn_id,
            requestId: r.request_id,
            status: r.status,
          }));
        const res = await client.query(
          `SELECT slot_key, host_instance_id, tenant_key, canvas_id, session_id, turn_id, request_id,
                  status, priority, enqueued_at
             FROM turn_queue_slots
            ORDER BY priority DESC, enqueued_at ASC, slot_key ASC`,
        );
        const rows = res.rows.map((r) => ({
          slotKey: r.slot_key,
          hostInstanceId: r.host_instance_id,
          tenantKey: r.tenant_key,
          canvasId: r.canvas_id,
          sessionId: r.session_id,
          turnId: r.turn_id,
          requestId: r.request_id,
          status: r.status,
          priority: Number(r.priority || 0),
          enqueuedAt: new Date(r.enqueued_at).getTime(),
        }));
        const out = await fn({
          rows,
          currentTime,
          expiresIso: new Date(currentTime + cfg.leaseTtlMs).toISOString(),
          insert: (row, expiresIso) => client.query(
            `INSERT INTO turn_queue_slots
               (slot_key, host_instance_id, tenant_key, canvas_id, session_id, turn_id, request_id, status, priority, enqueued_at, updated_at, lease_expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), $11)
             ON CONFLICT (slot_key) DO NOTHING`,
            [
              row.slotKey, hostInstanceId, row.tenantKey, row.canvasId, row.sessionId,
              row.turnId, row.requestId, row.status, row.priority,
              new Date(row.enqueuedAt).toISOString(), expiresIso,
            ],
          ),
          setStatus: (slotKey, status, expiresIso) => client.query(
            `UPDATE turn_queue_slots
                SET status = $2, updated_at = NOW(), lease_expires_at = $3
              WHERE slot_key = $1`,
            [slotKey, status, expiresIso],
          ),
          remove: (slotKey) => client.query('DELETE FROM turn_queue_slots WHERE slot_key = $1', [slotKey]),
        });
        await client.query('COMMIT');
        if (reapedQueued.length > 0 && typeof onReapedQueued === 'function') {
          Promise.resolve(onReapedQueued(reapedQueued)).catch(() => {});
        }
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    const previous = memLock;
    let releaseLock;
    memLock = new Promise((resolve) => { releaseLock = resolve; });
    await previous;
    try {
      const currentTime = now();
      // In-memory mode is single-process with no remote host crash recovery, so rows never TTL-expire here.
      const rows = [...localSlots.values()];
      sortQueuedRows(rows);
      return await fn({
        rows,
        currentTime,
        expiresIso: currentTime + cfg.leaseTtlMs,
        insert: async (row, expiresVal) => {
          localSlots.set(row.slotKey, { ...row, leaseExpiresAt: expiresVal });
        },
        setStatus: async (slotKey, status, expiresVal) => {
          const existing = localSlots.get(slotKey);
          if (existing) {
            existing.status = status;
            existing.leaseExpiresAt = expiresVal;
          }
        },
        remove: async (slotKey) => {
          localSlots.delete(slotKey);
        },
      });
    } finally {
      releaseLock();
    }
  }

  const syncLocalPositions = (orderedQueuedRows) => {
    for (const [slotKey, record] of queuedRecords.entries()) {
      const queue = computeQueueMeta(orderedQueuedRows, slotKey);
      emitLifecycle(record, queue);
    }
  };

  function createQueuedRecord(meta, callbacks, queue, enqueuedAt) {
    let resolveSettled;
    const settledPromise = new Promise((resolve) => { resolveSettled = resolve; });
    const record = {
      slotKey: meta.slotKey,
      tenantKey: meta.tenantKey,
      canvasId: meta.canvasId,
      sessionId: meta.sessionId,
      turnId: meta.turnId,
      requestId: meta.requestId,
      userText: meta.userText || '',
      selectedNodeIds: Array.isArray(meta.selectedNodeIds) ? meta.selectedNodeIds : [],
      permissionMode: meta.permissionMode || 'canvas',
      createdAt: meta.createdAt || new Date(enqueuedAt).toISOString(),
      priority: meta.priority || 0,
      enqueuedAt,
      queue,
      lifecycle: makeLifecycle(queue.position, queue.ahead, queue.estimatedWaitSec),
      listeners: new Set(),
      onPromoteListeners: new Set(),
      terminalSent: false,
      promoted: false,
      submitted: false,
      promotedEntry: null,
      markSubmitted: () => {
        record.submitted = true;
        promotingRecords.delete(record.slotKey);
      },
      settledPromise,
      resolveSettled,
      runPromoted: callbacks.runPromoted || (async () => null),
      onCancel: callbacks.onCancel || (async () => {}),
      onTimeout: callbacks.onTimeout || (async () => {}),
      timer: null,
    };
    if (cfg.maxWaitMs > 0) {
      record.timer = setTimeout(() => {
        void handleTimeout(record.slotKey);
      }, cfg.maxWaitMs);
      record.timer.unref?.();
    }
    return record;
  }

  async function terminateQueuedRecord(slotKey, reason, hookName) {
    const record = queuedRecords.get(slotKey);
    if (!record) return null;
    clearRecordTimer(record);
    queuedRecords.delete(slotKey);
    if (pgPool) localSlots.delete(slotKey);
    const orderedQueued = await withStateTx(async (tx) => {
      await tx.remove(slotKey);
      return tx.rows.filter((r) => r.status === 'queued' && r.slotKey !== slotKey);
    }).catch(() => {
      if (pgPool) pendingReleases.add(slotKey);
      return [];
    });
    if (orderedQueued.length > 0) {
      sortQueuedRows(orderedQueued);
      syncLocalPositions(orderedQueued);
    }
    ensurePollTimer();
    record.terminalSent = true;
    try {
      await record[hookName]?.(record, reason);
    } catch { /* best-effort callback */ }
    record.resolveSettled(null);
    void drain();
    return record;
  }

  async function handleTimeout(slotKey) {
    return terminateQueuedRecord(slotKey, 'queue_timeout', 'onTimeout');
  }

  async function admit(meta, callbacks = {}) {
    const tenantKey = String(meta.tenantKey || '').trim();
    const canvasId = String(meta.canvasId || '').trim();
    const sessionId = String(meta.sessionId || '').trim();
    const turnId = String(meta.turnId || '').trim();
    const requestId = String(meta.requestId || turnId).trim();
    const slotKey = buildSlotKey(tenantKey, canvasId, requestId);

    if (!hasLimits) {
      return {
        status: 'running',
        slotKey,
        queued: false,
        release: () => {},
      };
    }

    ensureHeartbeat();

    const outcome = await withStateTx(async (tx) => {
      if (draining || disposed) throw fail(503, 'host_draining');
      const existing = tx.rows.find((r) => r.slotKey === slotKey);
      const counts = tallyRows(tx.rows, tenantKey);

      if (existing) {
        if (existing.status === 'queued') {
          const queue = computeQueueMeta(counts.queuedRows, slotKey);
          return { kind: 'existing_queued', queue };
        }
        return { kind: 'existing_running' };
      }

      const canvasConflict = tx.rows.find(
        (r) => r.tenantKey === tenantKey && r.canvasId === canvasId && r.slotKey !== slotKey,
      );
      if (canvasConflict) {
        throw fail(409, 'session_busy');
      }

      const tenantAtCap = (cfg.maxActivePerTenant > 0 && counts.tenantRunning >= cfg.maxActivePerTenant)
        || (cfg.maxLivePerTenant > 0 && (counts.tenantRunning + counts.tenantParked) >= cfg.maxLivePerTenant);
      const globalAtCap = cfg.maxActiveGlobal > 0 && counts.globalRunning >= cfg.maxActiveGlobal;
      const liveAtCap = cfg.maxLiveGlobal > 0 && (counts.globalRunning + counts.globalParked) >= cfg.maxLiveGlobal;

      if (tenantAtCap && cfg.maxQueuedPerTenant > 0 && counts.tenantQueued >= cfg.maxQueuedPerTenant) {
        throw fail(429, 'concurrency_limit_reached');
      }
      if ((globalAtCap || liveAtCap) && cfg.maxQueuedGlobal > 0 && counts.globalQueued >= cfg.maxQueuedGlobal) {
        throw fail(429, 'queue_full');
      }

      if (canRunNow(counts, tenantKey) && !hasEarlierEligibleWaiter(tx.rows, tenantKey)) {
        const row = {
          slotKey,
          hostInstanceId,
          tenantKey,
          canvasId,
          sessionId,
          turnId,
          requestId,
          status: 'running',
          priority: 0,
          enqueuedAt: tx.currentTime,
          seq: ++seqCounter,
        };
        await tx.insert(row, tx.expiresIso);
        return { kind: 'running', row };
      }

      if (cfg.maxQueuedGlobal > 0 && counts.globalQueued >= cfg.maxQueuedGlobal) {
        throw fail(429, 'queue_full');
      }
      if (cfg.maxQueuedPerTenant > 0 && counts.tenantQueued >= cfg.maxQueuedPerTenant) {
        throw fail(429, 'concurrency_limit_reached');
      }

      const row = {
        slotKey,
        hostInstanceId,
        tenantKey,
        canvasId,
        sessionId,
        turnId,
        requestId,
        status: 'queued',
        priority: 0,
        enqueuedAt: tx.currentTime,
        seq: ++seqCounter,
      };
      await tx.insert(row, tx.expiresIso);
      const nextQueued = sortQueuedRows([...counts.queuedRows, row]);
      const queue = computeQueueMeta(nextQueued, slotKey);
      return { kind: 'queued', row, queue, enqueuedAt: tx.currentTime };
    });

    if (outcome.kind === 'running' || outcome.kind === 'existing_running') {
      if (pgPool && outcome.row) {
        localSlots.set(slotKey, { ...outcome.row, leaseExpiresAt: outcome.row.enqueuedAt + cfg.leaseTtlMs });
      }
      return {
        status: 'running',
        slotKey,
        queued: false,
        existing: outcome.kind === 'existing_running',
        release: () => release(slotKey),
      };
    }

    if (outcome.kind === 'existing_queued') {
      const existingRec = queuedRecords.get(slotKey);
      return {
        status: 'queued',
        slotKey,
        queued: true,
        existing: true,
        queue: existingRec?.queue || outcome.queue,
        record: existingRec || null,
      };
    }

    if (pgPool && outcome.row) {
      localSlots.set(slotKey, { ...outcome.row, leaseExpiresAt: outcome.enqueuedAt + cfg.leaseTtlMs });
    }
    const record = createQueuedRecord(
      { ...meta, tenantKey, canvasId, sessionId, turnId, requestId, priority: 0, slotKey },
      callbacks,
      outcome.queue,
      outcome.enqueuedAt,
    );
    queuedRecords.set(slotKey, record);
    ensurePollTimer();
    return {
      status: 'queued',
      slotKey,
      queued: true,
      queue: outcome.queue,
      record,
    };
  }

  function serializeSlotOp(slotKey, fn) {
    const prev = slotOpChains.get(slotKey) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    slotOpChains.set(slotKey, next);
    return next.finally(() => {
      if (slotOpChains.get(slotKey) === next) slotOpChains.delete(slotKey);
    });
  }

  async function markParked(slotKey) {
    if (!hasLimits || !slotKey) return;
    return serializeSlotOp(slotKey, async () => {
      const changed = await withStateTx(async (tx) => {
        const row = tx.rows.find((r) => r.slotKey === slotKey);
        if (!row || row.status !== 'running') return false;
        await tx.setStatus(slotKey, 'parked', tx.expiresIso);
        return true;
      }).catch(() => false);
      if (changed) {
        const local = localSlots.get(slotKey);
        if (local) local.status = 'parked';
        void drain();
      }
    });
  }

  async function markUnparked(slotKey) {
    if (!hasLimits || !slotKey) return;
    return serializeSlotOp(slotKey, async () => {
      const changed = await withStateTx(async (tx) => {
        const row = tx.rows.find((r) => r.slotKey === slotKey);
        if (!row || row.status !== 'parked') return false;
        await tx.setStatus(slotKey, 'running', tx.expiresIso);
        return true;
      }).catch(() => false);
      if (changed) {
        const local = localSlots.get(slotKey);
        if (local) local.status = 'running';
      }
    });
  }

  async function release(slotKey) {
    if (!hasLimits || !slotKey) return;
    return serializeSlotOp(slotKey, async () => {
      localSlots.delete(slotKey);
      promotingRecords.delete(slotKey);
      const rec = queuedRecords.get(slotKey);
      if (rec) {
        clearRecordTimer(rec);
        queuedRecords.delete(slotKey);
      }
      try {
        await withStateTx(async (tx) => {
          await tx.remove(slotKey);
        });
        pendingReleases.delete(slotKey);
      } catch {
        if (pgPool) pendingReleases.add(slotKey);
      }
      ensurePollTimer();
      void drain();
    });
  }

  async function drain() {
    if (!hasLimits || draining || disposed || queuedRecords.size === 0) return [];
    if (drainInFlight) return drainInFlight;
    drainInFlight = (async () => {
      const promoted = await withStateTx(async (tx) => {
        if (draining || disposed) return { chosen: [], remainingQueued: [] };
        const { running: byTenantRun, live: byTenantLive } = countByTenant(tx.rows);
        let globalRunning = 0;
        let globalParked = 0;
        const queuedRows = [];
        const busyCanvases = new Set();
        for (const row of tx.rows) {
          if (row.status === 'running') {
            globalRunning += 1;
            busyCanvases.add(JSON.stringify([row.tenantKey, row.canvasId]));
          } else if (row.status === 'parked') {
            globalParked += 1;
            busyCanvases.add(JSON.stringify([row.tenantKey, row.canvasId]));
          } else if (row.status === 'queued') {
            queuedRows.push(row);
          }
        }
        sortQueuedRows(queuedRows);
        const chosen = [];
        const remainingQueued = [];
        for (const row of queuedRows) {
          const canvasKey = JSON.stringify([row.tenantKey, row.canvasId]);
          if (busyCanvases.has(canvasKey)) {
            remainingQueued.push(row);
            continue;
          }
          const tRun = byTenantRun.get(row.tenantKey) || 0;
          const tLive = byTenantLive.get(row.tenantKey) || 0;
          const canGlobal = cfg.maxActiveGlobal === 0 || globalRunning < cfg.maxActiveGlobal;
          const canLive = cfg.maxLiveGlobal === 0 || (globalRunning + globalParked) < cfg.maxLiveGlobal;
          const canTenantRun = cfg.maxActivePerTenant === 0 || tRun < cfg.maxActivePerTenant;
          const canTenantLive = cfg.maxLivePerTenant === 0 || tLive < cfg.maxLivePerTenant;
          const isLocal = row.hostInstanceId === hostInstanceId && queuedRecords.has(row.slotKey);
          if (canGlobal && canLive && canTenantRun && canTenantLive) {
            if (isLocal) {
              await tx.setStatus(row.slotKey, 'running', tx.expiresIso);
              const rec = queuedRecords.get(row.slotKey);
              rec.promoted = true;
              globalRunning += 1;
              byTenantRun.set(row.tenantKey, tRun + 1);
              byTenantLive.set(row.tenantKey, tLive + 1);
              busyCanvases.add(canvasKey);
              chosen.push({ rec, row });
            } else {
              // Preserve strict global FIFO across hosts by reserving capacity for earlier eligible remote waiters.
              globalRunning += 1;
              byTenantRun.set(row.tenantKey, tRun + 1);
              byTenantLive.set(row.tenantKey, tLive + 1);
              busyCanvases.add(canvasKey);
              remainingQueued.push(row);
            }
          } else {
            remainingQueued.push(row);
          }
        }
        return { chosen, remainingQueued };
      }).catch(() => ({ chosen: [], remainingQueued: [] }));

      const { chosen, remainingQueued } = promoted;
      for (const { rec, row } of chosen) {
        clearRecordTimer(rec);
        queuedRecords.delete(rec.slotKey);
        promotingRecords.set(rec.slotKey, rec);
        localSlots.set(rec.slotKey, { ...row, status: 'running', leaseExpiresAt: now() + cfg.leaseTtlMs });
      }
      if (remainingQueued.length > 0 || chosen.length > 0) {
        syncLocalPositions(remainingQueued);
      }
      ensurePollTimer();
      for (const { rec } of chosen) {
        Promise.resolve()
          .then(() => rec.runPromoted(rec))
          .then((resolved) => { rec.settledRecord = resolved || null; })
          .catch(() => { rec.settledRecord = null; })
          .finally(() => {
            promotingRecords.delete(rec.slotKey);
            rec.resolveSettled(rec.settledRecord ?? null);
          });
      }
      return chosen.map((item) => item.rec);
    })().finally(() => {
      drainInFlight = null;
    });
    return drainInFlight;
  }

  function findQueuedByTurn(canvasId, turnId = '', requestId = '', tenantKey = '') {
    const cleanCanvas = String(canvasId || '').trim();
    const cleanTurn = String(turnId || '').trim();
    const cleanReq = String(requestId || '').trim();
    const cleanTenant = String(tenantKey || '').trim();
    for (const map of [queuedRecords, promotingRecords]) {
      for (const rec of map.values()) {
        if (map === promotingRecords && rec.submitted === true) continue;
        if (cleanTenant && rec.tenantKey !== cleanTenant) continue;
        if (rec.canvasId !== cleanCanvas) continue;
        if (cleanTurn && rec.turnId === cleanTurn) return rec;
        if (cleanReq && rec.requestId === cleanReq) return rec;
      }
    }
    return null;
  }

  function findQueuedForCanvas(canvasId, sessionId = '', tenantKey = '') {
    const cleanCanvas = String(canvasId || '').trim();
    const cleanSession = String(sessionId || '').trim();
    const cleanTenant = String(tenantKey || '').trim();
    for (const map of [queuedRecords, promotingRecords]) {
      for (const rec of map.values()) {
        if (map === promotingRecords && rec.submitted === true) continue;
        if (cleanTenant && rec.tenantKey !== cleanTenant) continue;
        if (rec.canvasId !== cleanCanvas) continue;
        if (cleanSession && rec.sessionId !== cleanSession) continue;
        return rec;
      }
    }
    return null;
  }

  async function hasRemoteLiveQueued({ tenantKey = '', canvasId = '', turnId = '', requestId = '' } = {}) {
    const cleanTurn = String(turnId || '').trim();
    const cleanReq = String(requestId || '').trim();
    if (!pgPool || !hasLimits || (!cleanTurn && !cleanReq)) return false;
    const res = await pgPool.query(
      `SELECT 1
         FROM turn_queue_slots
        WHERE tenant_key = $1
          AND canvas_id = $2
          AND status = 'queued'
          AND lease_expires_at > $3
          AND (($4 <> '' AND turn_id = $4) OR ($5 <> '' AND request_id = $5))
        LIMIT 1`,
      [String(tenantKey || '').trim(), String(canvasId || '').trim(), new Date(now()).toISOString(), cleanTurn, cleanReq],
    );
    return (res.rows?.length || 0) > 0;
  }

  function listQueued(tenantKey = '') {
    const cleanTenant = String(tenantKey || '').trim();
    const out = [];
    for (const rec of queuedRecords.values()) {
      if (cleanTenant && rec.tenantKey !== cleanTenant) continue;
      out.push(rec);
    }
    sortQueuedRows(out);
    return out;
  }

  async function cancel({ canvasId, sessionId = '', requestId = '', turnId = '', tenantKey = '' }) {
    const cleanCanvas = String(canvasId || '').trim();
    const cleanSession = String(sessionId || '').trim();
    const cleanReq = String(requestId || '').trim();
    const cleanTurn = String(turnId || '').trim();
    const cleanTenant = String(tenantKey || '').trim();
    let matched = null;
    for (const rec of queuedRecords.values()) {
      if (cleanTenant && rec.tenantKey !== cleanTenant) continue;
      if (rec.canvasId !== cleanCanvas) continue;
      if (cleanSession && rec.sessionId !== cleanSession) continue;
      if (cleanReq && rec.requestId !== cleanReq) continue;
      if (cleanTurn && rec.turnId !== cleanTurn) continue;
      matched = rec;
      break;
    }
    if (!matched) return { cancelled: false };
    await terminateQueuedRecord(matched.slotKey, 'cancelled', 'onCancel');
    return {
      cancelled: true,
      slotKey: matched.slotKey,
      turnId: matched.turnId,
      requestId: matched.requestId,
      sessionId: matched.sessionId,
    };
  }

  function beginDrain() {
    draining = true;
  }

  async function dispose() {
    draining = true;
    disposed = true;
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    const pending = [...queuedRecords.values()];
    queuedRecords.clear();
    promotingRecords.clear();
    for (const rec of pending) {
      clearRecordTimer(rec);
      rec.terminalSent = true;
    }
    let timeoutHandle = null;
    try {
      await Promise.race([
        Promise.allSettled(pending.map(async (rec) => {
          try { await rec.onTimeout?.(rec, 'turn_interrupted'); } catch { /* best-effort */ }
          rec.resolveSettled(null);
        })),
        new Promise((resolve) => {
          timeoutHandle = setTimeout(resolve, 5_000);
          timeoutHandle.unref?.();
        }),
      ]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
    for (const rec of pending) rec.resolveSettled(null);
    localSlots.clear();
    if (pgPool && hasLimits) {
      await pgPool.query('DELETE FROM turn_queue_slots WHERE host_instance_id = $1', [hostInstanceId]).catch(() => {});
    }
  }

  function stats() {
    let active = 0;
    let parked = 0;
    for (const row of localSlots.values()) {
      if (row.hostInstanceId !== hostInstanceId) continue;
      if (row.status === 'running') active += 1;
      else if (row.status === 'parked') parked += 1;
    }
    return {
      enabled: hasLimits,
      draining,
      active,
      parked,
      queued: queuedRecords.size,
      maxActiveGlobal: cfg.maxActiveGlobal,
      maxActivePerTenant: cfg.maxActivePerTenant,
      maxQueuedGlobal: cfg.maxQueuedGlobal,
      maxQueuedPerTenant: cfg.maxQueuedPerTenant,
      maxLiveGlobal: cfg.maxLiveGlobal,
      maxLivePerTenant: cfg.maxLivePerTenant,
    };
  }

  return {
    enabled: hasLimits,
    admit,
    markParked,
    markUnparked,
    release,
    drain,
    cancel,
    findQueuedByTurn,
    findQueuedForCanvas,
    hasRemoteLiveQueued,
    listQueued,
    beginDrain,
    dispose,
    runHeartbeatTick,
    stats,
  };
}
