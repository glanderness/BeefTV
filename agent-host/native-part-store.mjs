import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ID = /^[a-f0-9]{64}$/;
const MAX_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_STORE_BYTES = 512 * 1024 * 1024;
const MIME = new Set(['audio/wav', 'video/mp4']);
const error = (reason) => new Error(reason);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function sourceKey(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
      || typeof source.resourceId !== 'string' || !source.resourceId || typeof source.version !== 'string' || !source.version
      || JSON.stringify(source).length > 4096) {
    throw error('missing_media_source');
  }
  return JSON.stringify(Object.fromEntries(Object.entries(source).sort(([a], [b]) => a.localeCompare(b))));
}

function normalizeRef(ref) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return null;
  const scopeId = typeof ref.scopeId === 'string' && ref.scopeId.trim()
    ? ref.scopeId.trim()
    : typeof ref.canvasId === 'string'
      ? ref.canvasId.trim()
      : '';
  const sessionId = typeof ref.sessionId === 'string' ? ref.sessionId.trim() : '';
  if (!scopeId || !sessionId || scopeId.length > 256 || sessionId.length > 256) return null;
  return { scopeId, canvasId: scopeId, sessionId };
}

function refKey(ref) {
  const scopeId = ref.scopeId || ref.canvasId;
  return `${scopeId}\0${ref.sessionId}`;
}

function validateRefs(refs) {
  if (refs === undefined) return;
  if (!Array.isArray(refs) || refs.length > 4096) throw error('native_part_manifest_changed');
  for (const item of refs) {
    if (!normalizeRef(item)) throw error('native_part_manifest_changed');
  }
}

function atomic(directory, file, bytes) {
  const temporary = path.join(directory, `.part-${crypto.randomUUID()}`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
  catch (cause) { fs.closeSync(fd); fs.rmSync(temporary, { force: true }); throw cause; }
  fs.closeSync(fd);
  try { fs.renameSync(temporary, file); } catch (cause) { fs.rmSync(temporary, { force: true }); throw cause; }
  // Directory fsync makes the rename durable on supported local filesystems.
  // Windows cannot open directories with this POSIX mode.
  if (process.platform !== 'win32') {
    const handle = fs.openSync(directory, 'r');
    try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  }
}

function safeSessionSegment(sessionId) {
  const clean = String(sessionId || '').trim();
  if (!clean || clean === '.' || clean === '..' || /[/\\\0]/.test(clean) || clean.includes('..')) {
    throw error('invalid_native_part_reference');
  }
  return process.platform === 'win32' ? clean.replace(/:/g, '_') : clean;
}

function tenantHash(tenantKey) {
  return crypto.createHash('sha256').update(String(tenantKey)).digest('hex').slice(0, 16);
}

// These files are formal session media references, not disposable temp cache.
// Only a validated backend tool result is admitted; reads never create files.
// Eviction only removes parts with zero active/existing session references.
export function createNativePartStore({ directory, getTenantKey = null, getSessionId = null }) {
  if (!directory) throw error('native_part_directory_required');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

  function resolvePartition(refContext = null) {
    const activeTenant = String(refContext?.tenantKey ?? (typeof getTenantKey === 'function' ? getTenantKey() : '') ?? '').trim();
    if (!activeTenant) {
      return { dir: directory, tenantKey: '', sessionSegment: '' };
    }
    const rawSession = String(refContext?.sessionId ?? (typeof getSessionId === 'function' ? getSessionId() : '') ?? 'shared').trim() || 'shared';
    const sessionSegment = safeSessionSegment(rawSession);
    return {
      dir: path.join(directory, tenantHash(activeTenant), sessionSegment),
      tenantKey: activeTenant,
      sessionSegment,
    };
  }

  function manifest(id, targetDir = directory) {
    if (!ID.test(id)) throw error('invalid_native_part_reference');
    const file = path.join(targetDir, `${id}.json`);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw error('invalid_native_part_reference');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.version !== 1 || value.id !== id || value.sha256 !== id || !MIME.has(value.mimeType)
        || !Number.isInteger(value.size) || value.size <= 0 || value.size > MAX_BYTES
        || !Array.isArray(value.sources) || !value.sources.length) {
      throw error('native_part_manifest_changed');
    }
    for (const source of value.sources) sourceKey(source);
    validateRefs(value.refs);
    return value;
  }

  function read(reference) {
    const id = typeof reference === 'string' ? reference : reference?.id;
    const refSessionId = typeof reference === 'object' && reference ? reference.sessionId : undefined;
    const activeSessionId = typeof getSessionId === 'function' ? String(getSessionId() || '').trim() : '';
    const refPartition = resolvePartition(refSessionId ? { sessionId: refSessionId } : null);
    let targetDir = refPartition.dir;
    if (refSessionId && activeSessionId && refSessionId !== activeSessionId && refPartition.tenantKey && ID.test(String(id || ''))) {
      if (!fs.existsSync(path.join(targetDir, `${id}.json`))) {
        const activePartition = resolvePartition({ sessionId: activeSessionId });
        if (fs.existsSync(path.join(activePartition.dir, `${id}.json`))) {
          targetDir = activePartition.dir;
        }
      }
    }
    const stored = manifest(id, targetDir);
    const source = typeof reference === 'string' ? stored.sources[0] : reference.source;
    if (typeof reference !== 'string' && (reference.sha256 !== id || reference.mimeType !== stored.mimeType)) {
      throw error('native_part_manifest_changed');
    }
    if (!stored.sources.some((candidate) => sourceKey(candidate) === sourceKey(source))) {
      throw error('native_part_source_changed');
    }
    const file = path.join(targetDir, `${id}.bin`);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw error('invalid_native_part_reference');
    if (stat.size !== stored.size || stat.size > MAX_BYTES) throw error('media_content_changed');
    const bytes = fs.readFileSync(file);
    if (sha(bytes) !== id) throw error('media_content_changed');
    return { type: 'media', mimeType: stored.mimeType, data: bytes.toString('base64'), sha256: id, source };
  }

  function statSize(id, refContext = null) {
    if (!ID.test(String(id || ''))) return 0;
    try {
      const { dir: targetDir } = resolvePartition(refContext);
      const stored = manifest(id, targetDir);
      return stored.size;
    } catch {
      return 0;
    }
  }

  function write(part, refContext = null) {
    if (part?.type !== 'media' || !MIME.has(part.mimeType) || typeof part.data !== 'string'
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(part.data) || part.data.length > MAX_BYTES * 4 / 3 + 4 || !ID.test(part.sha256)) {
      throw error('invalid_media_content');
    }
    const bytes = Buffer.from(part.data, 'base64');
    if (!bytes.length || bytes.length > MAX_BYTES || bytes.toString('base64') !== part.data) {
      throw error('invalid_media_content');
    }
    if (sha(bytes) !== part.sha256) throw error('media_content_changed');
    const key = sourceKey(part.source);
    const id = part.sha256;
    const { dir: targetDir, tenantKey, sessionSegment } = resolvePartition(refContext);
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    const file = path.join(targetDir, `${id}.json`);
    const sessionRef = normalizeRef(refContext || {
      scopeId: part.source?.scopeId ?? part.source?.canvasId,
      sessionId: typeof getSessionId === 'function' ? getSessionId() : '',
    });
    let value = {
      version: 1,
      id,
      sha256: id,
      mimeType: part.mimeType,
      size: bytes.length,
      sources: [part.source],
      ...(sessionRef ? { refs: [sessionRef] } : {}),
    };
    if (fs.existsSync(file)) {
      const previous = manifest(id, targetDir);
      const binFile = path.join(targetDir, `${id}.bin`);
      const binStat = fs.lstatSync(binFile);
      if (!binStat.isFile() || binStat.isSymbolicLink() || binStat.size !== previous.size || sha(fs.readFileSync(binFile)) !== id) {
        throw error('media_content_changed');
      }
      if (previous.mimeType !== part.mimeType) throw error('native_part_manifest_changed');
      value = previous;
      if (!value.sources.some((source) => sourceKey(source) === key)) value.sources.push(part.source);
      if (sessionRef) {
        const refs = Array.isArray(value.refs) ? value.refs : [];
        if (!refs.some((item) => refKey(item) === refKey(sessionRef))) {
          refs.push(sessionRef);
        }
        value.refs = refs;
      }
    } else {
      atomic(targetDir, path.join(targetDir, `${id}.bin`), bytes);
    }
    atomic(targetDir, file, JSON.stringify(value));
    return {
      id,
      sha256: id,
      mimeType: part.mimeType,
      source: part.source,
      ...(tenantKey ? { sessionId: sessionSegment } : {}),
    };
  }

  function listManifestIds(targetDir = directory) {
    let entries;
    try { entries = fs.readdirSync(targetDir); } catch { return []; }
    const ids = [];
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      if (ID.test(id)) ids.push(id);
    }
    return ids;
  }

  function listPartitionDirs({ tenantKey = '' } = {}) {
    const activeTenant = String(tenantKey || '').trim();
    if (!activeTenant) return [directory];
    const tPath = path.join(directory, tenantHash(activeTenant));
    let sessEntries;
    try { sessEntries = fs.readdirSync(tPath, { withFileTypes: true }); } catch { return []; }
    const dirs = [];
    for (const sEntry of sessEntries) {
      if (sEntry.isDirectory()) dirs.push(path.join(tPath, sEntry.name));
    }
    return dirs;
  }

  function releaseSession(scopeId, sessionId, extra = {}) {
    const target = normalizeRef({ scopeId, sessionId });
    if (!target) return { updated: 0, unreferencedIds: [] };
    const { dir: targetDir } = resolvePartition({ tenantKey: extra?.tenantKey, sessionId });
    const targetKey = refKey(target);
    let updated = 0;
    const unreferencedIds = [];
    for (const id of listManifestIds(targetDir)) {
      let stored;
      try { stored = manifest(id, targetDir); } catch { continue; }
      if (!Array.isArray(stored.refs)) continue;
      const nextRefs = stored.refs.filter((item) => refKey(item) !== targetKey);
      if (nextRefs.length === stored.refs.length) continue;
      stored.refs = nextRefs;
      atomic(targetDir, path.join(targetDir, `${id}.json`), JSON.stringify(stored));
      updated += 1;
      if (nextRefs.length === 0) unreferencedIds.push(id);
    }
    return { updated, unreferencedIds };
  }

  function copySessionRefs(scopeId, fromSessionId, toSessionId, extra = {}) {
    const fromRef = normalizeRef({ scopeId, sessionId: fromSessionId });
    const toRef = normalizeRef({ scopeId, sessionId: toSessionId });
    if (!fromRef || !toRef || refKey(fromRef) === refKey(toRef)) return { copied: 0 };
    const fromKey = refKey(fromRef);
    const toKey = refKey(toRef);
    const { dir: srcDir, tenantKey } = resolvePartition({ tenantKey: extra?.tenantKey, sessionId: fromSessionId });
    const { dir: dstDir } = resolvePartition({ tenantKey: extra?.tenantKey, sessionId: toSessionId });
    let copied = 0;
    for (const id of listManifestIds(srcDir)) {
      let stored;
      try { stored = manifest(id, srcDir); } catch { continue; }
      if (!Array.isArray(stored.refs)) continue;
      if (!stored.refs.some((item) => refKey(item) === fromKey)) continue;
      if (tenantKey && srcDir !== dstDir) {
        fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
        const srcBin = path.join(srcDir, `${id}.bin`);
        const dstBin = path.join(dstDir, `${id}.bin`);
        if (fs.existsSync(srcBin) && !fs.existsSync(dstBin)) {
          fs.copyFileSync(srcBin, dstBin);
        }
        const cloned = JSON.parse(JSON.stringify(stored));
        if (!cloned.refs.some((item) => refKey(item) === toKey)) cloned.refs.push(toRef);
        atomic(dstDir, path.join(dstDir, `${id}.json`), JSON.stringify(cloned));
        copied += 1;
        continue;
      }
      if (stored.refs.some((item) => refKey(item) === toKey)) continue;
      stored.refs = [...stored.refs, toRef];
      atomic(srcDir, path.join(srcDir, `${id}.json`), JSON.stringify(stored));
      copied += 1;
    }
    return { copied };
  }

  function cleanupSession(sessionId, { tenantKey } = {}) {
    const tKey = String(tenantKey ?? (typeof getTenantKey === 'function' ? getTenantKey() : '') ?? '').trim();
    if (!tKey || !sessionId) return { deleted: false };
    const tenantDir = path.join(directory, tenantHash(tKey));
    const targetDir = path.join(tenantDir, safeSessionSegment(sessionId));
    if (!fs.existsSync(targetDir)) return { deleted: false };
    fs.rmSync(targetDir, { recursive: true, force: true });
    try {
      if (fs.readdirSync(tenantDir).length === 0) fs.rmdirSync(tenantDir);
    } catch { /* ignore */ }
    return { deleted: true, dir: targetDir };
  }

  function cleanupTenant(tenantKey) {
    const tKey = String(tenantKey || '').trim();
    if (!tKey) return { deleted: false };
    const tenantDir = path.join(directory, tenantHash(tKey));
    if (!fs.existsSync(tenantDir)) return { deleted: false };
    fs.rmSync(tenantDir, { recursive: true, force: true });
    return { deleted: true, dir: tenantDir };
  }

  // Reference-aware eviction: NEVER evicts any part with >=1 live session reference
  // regardless of mtime or total store bytes. Only reference-tracked parts with zero
  // live references are eligible for deletion when tracked totalBytes exceeds maxTotalBytes.
  // Legacy manifests without a `refs` array are excluded from evictable byte accounting
  // so legacy un-evictable files never distort GC of reference-tracked parts.
  function pruneUnreferenced({ maxTotalBytes = DEFAULT_MAX_STORE_BYTES, isSessionAlive = null, tenantKey = undefined } = {}) {
    const limit = Number.isFinite(maxTotalBytes) && maxTotalBytes >= 0 ? maxTotalBytes : DEFAULT_MAX_STORE_BYTES;
    const activeTenant = String(tenantKey ?? (typeof getTenantKey === 'function' ? getTenantKey() : '') ?? '').trim();
    const records = [];
    let totalBytes = 0;
    let legacyBytes = 0;

    for (const targetDir of listPartitionDirs({ tenantKey: activeTenant })) {
      for (const id of listManifestIds(targetDir)) {
        let stored;
        try { stored = manifest(id, targetDir); } catch { continue; }
        const binFile = path.join(targetDir, `${id}.bin`);
        const jsonFile = path.join(targetDir, `${id}.json`);
        let binSize = 0;
        let mtimeMs = 0;
        try {
          const stat = fs.lstatSync(binFile);
          if (stat.isFile() && !stat.isSymbolicLink()) {
            binSize = stat.size;
            mtimeMs = stat.mtimeMs;
          }
        } catch { /* missing bin */ }

        const isTracked = Array.isArray(stored.refs);
        if (!isTracked) {
          legacyBytes += binSize;
          records.push({ id, binFile, jsonFile, binSize, mtimeMs, unreferenced: false });
          continue;
        }
        totalBytes += binSize;

        let liveRefs = stored.refs;
        if (typeof isSessionAlive === 'function') {
          liveRefs = stored.refs.filter((ref) => {
            try { return Boolean(isSessionAlive(ref.scopeId || ref.canvasId, ref.sessionId, activeTenant)); }
            catch { return true; }
          });
          if (liveRefs.length !== stored.refs.length) {
            stored.refs = liveRefs;
            atomic(targetDir, jsonFile, JSON.stringify(stored));
          }
        }
        const unreferenced = liveRefs.length === 0;
        records.push({ id, binFile, jsonFile, binSize, mtimeMs, unreferenced });
      }
    }

    const deleted = [];
    let reclaimedBytes = 0;
    if (totalBytes > limit) {
      const candidates = records
        .filter((item) => item.unreferenced)
        .sort((a, b) => a.mtimeMs - b.mtimeMs || a.id.localeCompare(b.id));
      for (const item of candidates) {
        if (totalBytes <= limit) break;
        fs.rmSync(item.binFile, { force: true });
        fs.rmSync(item.jsonFile, { force: true });
        totalBytes = Math.max(0, totalBytes - item.binSize);
        reclaimedBytes += item.binSize;
        deleted.push(item.id);
      }
    }

    return {
      deleted,
      kept: records.length - deleted.length,
      totalBytes,
      legacyBytes,
      reclaimedBytes,
    };
  }

  return {
    write,
    read,
    statSize,
    releaseSession,
    copySessionRefs,
    cleanupSession,
    cleanupTenant,
    pruneUnreferenced,
  };
}
