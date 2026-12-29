import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// The existing synchronous spend* functions reserve through these setters.
// When persist=true (desktop SQLite mode), persist before dispatch so a crash
// never gives the turn another full budget. Hosted Web PG mode passes
// persist=false to avoid local disk fsync on ephemeral pods (in-memory only;
// durable DB-backed counters are deferred unless hard per-turn caps require
// cross-restart enforcement).
export function createDurableTurnBudget(entry, { maxRequests = 0, maxToolSteps = 0, persist = true } = {}) {
  if (!entry.turn?.turnId) throw new Error('durable_budget_identity_missing');
  if (persist && !entry.budgetDirectory) throw new Error('durable_budget_identity_missing');
  const file = persist
    ? path.join(entry.budgetDirectory, `${crypto.createHash('sha256').update(entry.turn.turnId).digest('hex')}.json`)
    : null;
  const persistCounts = persist && (Number(maxRequests) > 0 || Number(maxToolSteps) > 0);
  let hasDiskFile = false;
  let used = { version: 1, sessionId: entry.sessionId, turnId: entry.turn.turnId, requests: 0, toolSteps: 0 };
  if (persist) {
    try {
      used = JSON.parse(fs.readFileSync(file, 'utf8'));
      hasDiskFile = true;
      if (used.version !== 1 || used.sessionId !== entry.sessionId || used.turnId !== entry.turn.turnId ||
        !['requests', 'toolSteps'].every((key) => Number.isSafeInteger(used[key]) && used[key] >= 0)) throw new Error('invalid budget');
    } catch (error) { if (error.code !== 'ENOENT') throw Object.assign(new Error('durable_budget_corrupt'), { reason: 'durable_budget_corrupt' }); }
  }
  const budget = { maxRequests, maxToolSteps, generation: entry.generation };
  function save(key, value) {
    if (key !== 'failure' && (!Number.isSafeInteger(value) || value < 0)) throw new Error('invalid durable budget count');
    const next = { ...used, [key]: value };
    if (!persist || (key !== 'failure' && !persistCounts && !hasDiskFile)) {
      used = next;
      return;
    }
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    let fd;
    try {
      fs.mkdirSync(entry.budgetDirectory, { recursive: true, mode: 0o700 });
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(next)); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(temporary, file);
      if (process.platform !== 'win32') {
        fd = fs.openSync(entry.budgetDirectory, 'r'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      }
      used = next;
      hasDiskFile = true;
    } catch (error) {
      throw Object.assign(new Error('durable_budget_storage_unavailable'), { reason: 'durable_budget_storage_unavailable', cause: error });
    } finally {
      if (fd !== undefined) try { fs.closeSync(fd); } catch {}
      try { fs.unlinkSync(temporary); } catch {}
    }
  }
  for (const key of ['requests', 'toolSteps']) Object.defineProperty(budget, key, {
    enumerable: true, get: () => used[key], set: (value) => save(key, value),
  });
  Object.defineProperty(budget, 'failure', { enumerable: true, get: () => used.failure,
    set: (value) => save('failure', value ? { allowed: false, reason: String(value.reason || 'budget_exhausted'),
      message: String(value.message || '').slice(0, 4096) } : null) });
  return budget;
}
