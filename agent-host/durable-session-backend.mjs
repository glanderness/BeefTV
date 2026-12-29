// Durable 会话存储后端抽象：在本地 SQLite（桌面模式）与 PostgreSQL 共享 8 表（多租户服务端模式）之间提供统一原语。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { canvasKey } from './session-identity.mjs';
import {
  openPgSessionStorage,
  pgClearCurrentPointer,
  pgCreateSessionMeta,
  pgDeleteSession,
  pgForkSessionData,
  pgGetSessionMeta,
  pgListScopeSessions,
  pgReadCurrentPointer,
  pgSetCurrentPointer,
  pgSwapStagedSession,
  pgUpdateSessionMeta,
} from './durable-pg-storage.mjs';

const ID_PATTERN = /^durable:([a-f0-9-]{36})$/;

function writeJsonAtomic(filePath, payload, { exclusive = false } = {}) {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload), {
      ...(exclusive ? { flag: 'wx' } : {}),
      mode: 0o600,
    });
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function createDurableSessionBackend({
  pgPool = null,
  sessionRoot,
  durableVersion,
  isDurableSessionId,
  scopeKeyOf = (canvasId) => canvasId,
  fail,
}) {
  const isPg = Boolean(pgPool);
  const directoryByScope = (scopeKey) => path.join(sessionRoot, canvasKey(scopeKey));
  const durableDirectoryByScope = (scopeKey) => path.join(directoryByScope(scopeKey), 'durable');
  const currentPathByScope = (scopeKey) => path.join(directoryByScope(scopeKey), 'current.json');

  const directory = (canvasId) => directoryByScope(scopeKeyOf(canvasId));
  const durableDirectory = (canvasId) => durableDirectoryByScope(scopeKeyOf(canvasId));
  const currentPath = (canvasId) => currentPathByScope(scopeKeyOf(canvasId));

  async function openStorage(scopeKey, sessionId, { readOnly = false } = {}) {
    if (isPg) return openPgSessionStorage(pgPool, sessionId, { scopeKey });
    const uuid = ID_PATTERN.exec(sessionId)?.[1];
    if (!uuid) throw fail('session_not_found');
    const dir = durableDirectoryByScope(scopeKey);
    if (!readOnly) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return openNodeSqliteStorage(path.join(dir, `${uuid}.sqlite`));
  }

  async function readManifest(canvasId, sessionId, scopeKey = scopeKeyOf(canvasId)) {
    if (isPg) {
      const meta = await pgGetSessionMeta(pgPool, scopeKey, sessionId);
      if (!meta) throw fail('session_not_found');
      return meta;
    }
    const uuid = ID_PATTERN.exec(sessionId)?.[1];
    if (!uuid) throw fail('session_not_found');
    let rawManifest;
    try {
      rawManifest = fs.readFileSync(path.join(durableDirectoryByScope(scopeKey), `${uuid}.json`), 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') throw fail('session_not_found');
      if (error?.code === 'EISDIR') throw fail('corrupt_session_manifest');
      throw error;
    }
    try {
      return JSON.parse(rawManifest);
    } catch (error) {
      throw Object.assign(fail('corrupt_session_manifest'), { cause: error });
    }
  }

  async function ensureManifest(canvasId, sessionId, handoffSourceId = '', scopeKey = scopeKeyOf(canvasId)) {
    if (isPg) {
      const { created, meta } = await pgCreateSessionMeta(pgPool, {
        sessionId,
        scopeKey,
        canvasId,
        handoffSourceId,
        durableVersion,
      });
      if (!created && meta.handoffSourceId !== handoffSourceId) {
        throw fail('handoff_source_conflict');
      }
      return { created };
    }
    const uuid = ID_PATTERN.exec(sessionId)?.[1];
    const dir = durableDirectoryByScope(scopeKey);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${uuid}.json`);
    const created = !handoffSourceId || !fs.existsSync(file);
    if (created) {
      writeJsonAtomic(file, {
        sessionId,
        canvasId,
        handoffSourceId,
        version: durableVersion,
        createdAt: new Date().toISOString(),
      }, { exclusive: true });
    } else if (JSON.parse(fs.readFileSync(file, 'utf8')).handoffSourceId !== handoffSourceId) {
      throw fail('handoff_source_conflict');
    }
    return { created };
  }

  function hasSessionSync(canvasId, sessionId, scopeKey = scopeKeyOf(canvasId)) {
    if (!isDurableSessionId(sessionId)) return false;
    if (isPg) {
      throw new Error('pg_storage_requires_hasSessionAsync');
    }
    try {
      const uuid = ID_PATTERN.exec(sessionId)[1];
      const manifest = JSON.parse(fs.readFileSync(path.join(durableDirectoryByScope(scopeKey), `${uuid}.json`), 'utf8'));
      return manifest.canvasId === canvasId && manifest.sessionId === sessionId && manifest.version === durableVersion;
    } catch {
      return false;
    }
  }

  async function hasSessionAsync(canvasId, sessionId, scopeKey = scopeKeyOf(canvasId)) {
    if (!isDurableSessionId(sessionId)) return false;
    if (!isPg) return hasSessionSync(canvasId, sessionId, scopeKey);
    const meta = await pgGetSessionMeta(pgPool, scopeKey, sessionId);
    return Boolean(meta && meta.canvasId === canvasId && meta.sessionId === sessionId && meta.version === durableVersion);
  }

  async function publishPointer(entry) {
    const scopeKey = entry.scopeKey || scopeKeyOf(entry.canvasId);
    try {
      if (isPg) {
        await pgSetCurrentPointer(pgPool, scopeKey, entry.sessionId);
        return;
      }
      fs.mkdirSync(directoryByScope(scopeKey), { recursive: true, mode: 0o700 });
      writeJsonAtomic(currentPathByScope(scopeKey), {
        sessionId: entry.sessionId,
        kind: 'durable',
        version: durableVersion,
      });
    } catch (cause) {
      throw Object.assign(fail('session_pointer_failed'), { cause });
    }
  }

  async function clearPointerByScope(scopeKey) {
    if (isPg) {
      await pgClearCurrentPointer(pgPool, scopeKey);
      return;
    }
    fs.rmSync(currentPathByScope(scopeKey), { force: true });
  }

  async function readCurrentPointerPg(canvasId, scopeKey = scopeKeyOf(canvasId)) {
    if (!isPg) return '';
    return pgReadCurrentPointer(pgPool, scopeKey);
  }

  async function listSessionMeta(canvasId, scopeKey = scopeKeyOf(canvasId)) {
    if (isPg) {
      const rows = await pgListScopeSessions(pgPool, scopeKey, durableVersion);
      return rows.map((row) => ({ name: `${row.sessionId}.pg`, info: row }));
    }
    const dir = durableDirectoryByScope(scopeKey);
    if (!fs.existsSync(dir)) return [];
    const items = [];
    for (const name of fs.readdirSync(dir).filter((file) => /^[a-f0-9-]{36}\.json$/.test(file))) {
      items.push({ name, filePath: path.join(dir, name), expectedSessionId: `durable:${name.slice(0, -5)}` });
    }
    return items;
  }

  async function copyForkStorage({ canvasId, scopeKey = scopeKeyOf(canvasId), srcSessionId, dstSessionId, srcUuid, dstUuid }) {
    if (isPg) {
      await pgForkSessionData(pgPool, { srcSessionId, dstSessionId, scopeKey, canvasId, durableVersion });
      return;
    }
    const dir = durableDirectoryByScope(scopeKey);
    fs.copyFileSync(path.join(dir, `${srcUuid}.sqlite`), path.join(dir, `${dstUuid}.sqlite`));
    const srcWal = path.join(dir, `${srcUuid}.sqlite-wal`);
    if (fs.existsSync(srcWal)) fs.copyFileSync(srcWal, path.join(dir, `${dstUuid}.sqlite-wal`));
  }

  async function commitForkManifest({ canvasId, scopeKey = scopeKeyOf(canvasId), dstSessionId, dstUuid, createdAt, conversationId, forkedFrom }) {
    if (isPg) {
      await pgUpdateSessionMeta(pgPool, dstSessionId, { scopeKey, conversationId, forkedFrom });
      return;
    }
    const dir = durableDirectoryByScope(scopeKey);
    writeJsonAtomic(path.join(dir, `${dstUuid}.json`), {
      sessionId: dstSessionId,
      canvasId,
      version: durableVersion,
      createdAt,
      conversationId,
      forkedFrom,
    });
  }

  async function removeLocalArtifacts(scopeKey, sessionId) {
    const uuid = ID_PATTERN.exec(sessionId)?.[1];
    if (!uuid) return;
    const dir = durableDirectoryByScope(scopeKey);
    const suffixes = isPg ? ['.budget'] : ['.json', '.sqlite', '.sqlite-wal', '.sqlite-shm', '.budget'];
    for (const suffix of suffixes) {
      fs.rmSync(path.join(dir, `${uuid}${suffix}`), { recursive: true, force: true });
    }
  }

  async function deleteSessionStorage(scopeKey, sessionId) {
    if (isPg) {
      await pgDeleteSession(pgPool, scopeKey, sessionId);
    }
    await removeLocalArtifacts(scopeKey, sessionId);
  }

  async function swapStagedSessionPg({
    stagingSessionId,
    targetSessionId,
    scopeKey,
    canvasId,
    conversationId = null,
    forkedFrom = null,
  }) {
    if (!isPg) throw new Error('swapStagedSessionPg_requires_postgres');
    await pgSwapStagedSession(pgPool, {
      stagingSessionId,
      targetSessionId,
      scopeKey,
      canvasId,
      durableVersion,
      conversationId,
      forkedFrom,
    });
  }

  return {
    isPg,
    directory,
    directoryByScope,
    durableDirectory,
    durableDirectoryByScope,
    currentPath,
    currentPathByScope,
    openStorage,
    readManifest,
    ensureManifest,
    hasSessionSync,
    hasSessionAsync,
    publishPointer,
    clearPointerByScope,
    readCurrentPointerPg,
    listSessionMeta,
    copyForkStorage,
    commitForkManifest,
    removeLocalArtifacts,
    deleteSessionStorage,
    swapStagedSessionPg,
  };
}
