// Pi Durable shared 8-table PostgreSQL storage adapter.
// Partitions all durable records by `session_id` across 8 fixed tables:
//   durable_metadata, durable_record_ids, durable_conversations, durable_entries,
//   durable_tasks, durable_submissions, durable_documents, durable_document_revisions.
// Uses instance-scoped int8 parsing (never mutating global pg.types) and per-session
// `SELECT ... FOR UPDATE` row locking on `durable_metadata` so distinct sessions write
// concurrently without blocking while writes to the same session serialize cleanly.
import pg from 'pg';
import { apply } from '@earendil-works/chord/delta';
import { StorageRequestError } from '@earendil-works/pi-durable';
import {
  PgCommitState,
  PgPendingWrites,
  addressParts,
  claimOf,
  encodeIndexedString,
  encodeJson,
  isCurrentOnly,
  parseJson,
  prepareDocumentActions,
  scopeColumns,
} from './durable-pg-commit.mjs';
import { createPgSessionHelpers } from './durable-pg-sessions.mjs';

const { Pool } = pg;

const SCHEMA_ADVISORY_LOCK_KEY = 73219481;
const schemaReadyByPool = new WeakMap();

const idFromNumber = (value) => value;
const seqFromNumber = (value) => value;

function scanStart(requested, cursor, fallback) {
  if (requested !== undefined && requested !== 'ascending' && requested !== 'descending') {
    throw new StorageRequestError(`Invalid scan order: ${String(requested)}`);
  }
  if (cursor === undefined) {
    return { order: requested ?? fallback, after: undefined };
  }
  const { after, order: stored } = cursor;
  if (typeof after !== 'number' || !Number.isSafeInteger(after)) {
    throw new StorageRequestError('Invalid storage cursor');
  }
  if (stored !== undefined && stored !== 'ascending' && stored !== 'descending') {
    throw new StorageRequestError('Invalid storage cursor');
  }
  const order = stored ?? fallback;
  if (requested !== undefined && requested !== order) {
    throw new StorageRequestError(`The cursor continues a ${order} scan; the query asks for ${requested}`);
  }
  return { order, after };
}

const nextCursor = (id, order) => ({ after: id, order });

const cursorId = (cursor) => {
  const after = cursor?.after;
  if (after === undefined) return undefined;
  if (typeof after !== 'number' || !Number.isSafeInteger(after)) {
    throw new StorageRequestError('Invalid storage cursor');
  }
  return idFromNumber(after);
};

const page = (values, limit, order = 'ascending') => {
  const items = values.slice(0, limit);
  if (values.length <= limit) return { items };
  return { items, next: nextCursor(items.at(-1).id, order) };
};

const scanSql = (start) =>
  start.order === 'ascending'
    ? { op: '>', param: start.after ?? -1, direction: 'ASC' }
    : { op: '<', param: start.after ?? Number.MAX_SAFE_INTEGER, direction: 'DESC' };

const isAliveAt = (record, at) => {
  if (at === 'current') return record.retiredAt === undefined;
  return record.createdAt <= at && (record.retiredAt === undefined || at < record.retiredAt);
};

export function createPgStoragePool(databaseUrl, options = {}) {
  if (!databaseUrl || typeof databaseUrl !== 'string') {
    throw new Error('BEEFTV_AGENT_DATABASE_URL is required for postgres storage');
  }
  const baseTypes = pg.types;
  const parseInt8 = (val) => {
    const num = Number(val);
    if (!Number.isSafeInteger(num)) {
      throw new Error(`PostgreSQL int8 value ${val} exceeds JavaScript safe integer range`);
    }
    return num;
  };
  const instanceTypes = {
    getTypeParser(oid, format = 'text') {
      if (oid === 20 && format === 'text') return parseInt8;
      return baseTypes.getTypeParser(oid, format);
    },
  };
  return new Pool({
    connectionString: databaseUrl,
    max: Number.isInteger(options.max) && options.max > 0 ? options.max : 20,
    ...options,
    types: instanceTypes,
  });
}

const PG_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS durable_metadata (
    session_id TEXT PRIMARY KEY,
    next_id TEXT NOT NULL DEFAULT '2',
    next_seq BIGINT NOT NULL DEFAULT 1,
    scope_key TEXT,
    canvas_id TEXT,
    handoff_source_id TEXT,
    durable_version TEXT,
    conversation_id BIGINT,
    forked_from TEXT,
    is_current BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS durable_metadata_by_scope
    ON durable_metadata (scope_key, durable_version, is_current)`,
  `CREATE TABLE IF NOT EXISTS durable_record_ids (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    record_type TEXT NOT NULL CHECK (record_type IN ('conversation', 'entry', 'task', 'submission', 'document')),
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS durable_conversations (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    owner_conversation_id BIGINT,
    owner_task_id BIGINT,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS durable_conversations_by_owner_conversation
    ON durable_conversations (session_id, owner_conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS durable_conversations_by_owner_task
    ON durable_conversations (session_id, owner_task_id, id)`,
  `CREATE TABLE IF NOT EXISTS durable_entries (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    head BIGINT,
    commit_seq BIGINT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS durable_entries_by_conversation
    ON durable_entries (session_id, conversation_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS durable_entries_heads_by_conversation
    ON durable_entries (session_id, conversation_id, id DESC) WHERE head IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS durable_tasks (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'waiting', 'sleeping', 'completing', 'terminal')),
    abort_requested SMALLINT NOT NULL CHECK (abort_requested IN (0, 1)),
    background SMALLINT NOT NULL CHECK (background IN (0, 1)),
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS durable_tasks_by_status ON durable_tasks (session_id, status, id)`,
  `CREATE INDEX IF NOT EXISTS durable_tasks_by_conversation ON durable_tasks (session_id, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS durable_tasks_by_kind ON durable_tasks (session_id, kind, id)`,
  `CREATE INDEX IF NOT EXISTS durable_tasks_by_abort_requested ON durable_tasks (session_id, abort_requested, id)`,
  `CREATE INDEX IF NOT EXISTS durable_tasks_by_background ON durable_tasks (session_id, background, id)`,
  `CREATE TABLE IF NOT EXISTS durable_submissions (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    request_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'placed', 'done', 'unanswered')),
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS durable_submissions_by_request ON durable_submissions (session_id, conversation_id, request_id)`,
  `CREATE INDEX IF NOT EXISTS durable_submissions_by_conversation ON durable_submissions (session_id, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS durable_submissions_by_status ON durable_submissions (session_id, status, id)`,
  `CREATE TABLE IF NOT EXISTS durable_documents (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    kind TEXT NOT NULL,
    family SMALLINT NOT NULL CHECK (family IN (0, 1)),
    key_value TEXT NOT NULL,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('session', 'conversation', 'task')),
    owner_id BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    retired_at BIGINT,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS durable_documents_by_address
    ON durable_documents (session_id, kind, scope_kind, owner_id, family, key_value, created_at DESC, retired_at)`,
  `CREATE INDEX IF NOT EXISTS durable_documents_by_scope ON durable_documents (session_id, scope_kind, owner_id, id)`,
  `CREATE INDEX IF NOT EXISTS durable_documents_by_scope_kind ON durable_documents (session_id, scope_kind, owner_id, kind, id)`,
  `CREATE TABLE IF NOT EXISTS durable_document_revisions (
    session_id TEXT NOT NULL,
    document_id BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')),
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (session_id, document_id, seq)
  )`,
  `CREATE INDEX IF NOT EXISTS durable_document_revisions_by_kind
    ON durable_document_revisions (session_id, document_id, kind, seq DESC)`,
];

const PG_INDEXED_STRING_MIGRATION_STATEMENTS = [
  // Pi Durable 1.8.0+ stores indexed strings as plain text instead of JSON string literals.
  // Derive values from each row's authoritative `record` JSON so re-running is idempotent and
  // already-plain-text values containing literal quotes are left untouched.
  `UPDATE durable_tasks
     SET kind = record::jsonb->>'kind'
   WHERE kind LIKE '"%'
     AND kind IS DISTINCT FROM (record::jsonb->>'kind')`,
  `UPDATE durable_submissions
     SET request_id = record::jsonb->>'requestId'
   WHERE request_id IS NOT NULL
     AND request_id LIKE '"%'
     AND request_id IS DISTINCT FROM (record::jsonb->>'requestId')`,
  `UPDATE durable_documents
     SET kind = record::jsonb->>'kind',
         key_value = COALESCE(record::jsonb->>'key', '')
   WHERE (kind LIKE '"%' AND kind IS DISTINCT FROM (record::jsonb->>'kind'))
      OR (key_value LIKE '"%' AND key_value IS DISTINCT FROM COALESCE(record::jsonb->>'key', ''))`,
];

export async function ensurePgSchema(pool) {
  let pending = schemaReadyByPool.get(pool);
  if (!pending) {
    pending = (async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_ADVISORY_LOCK_KEY]);
        for (const stmt of PG_SCHEMA_STATEMENTS) {
          await client.query(stmt);
        }
        for (const stmt of PG_INDEXED_STRING_MIGRATION_STATEMENTS) {
          await client.query(stmt);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        schemaReadyByPool.delete(pool);
        throw error;
      } finally {
        client.release();
      }
    })();
    schemaReadyByPool.set(pool, pending);
  }
  return pending;
}

export class PgStorage {
  pool;
  sessionId;
  nextId;
  closed = false;
  closing;
  admittedReads = 0;
  readsDrained;

  constructor(pool, sessionId, nextId) {
    this.pool = pool;
    this.sessionId = sessionId;
    this.nextId = nextId;
  }

  async commit(batches, receive, _context) {
    this.assertOpen();
    const seqs = [];
    let refused;
    let candidateNextId = this.nextId;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const metaRes = await client.query(
        'SELECT next_id, next_seq FROM durable_metadata WHERE session_id = $1 FOR UPDATE',
        [this.sessionId],
      );
      if (metaRes.rows.length === 0) throw new Error('Durable PostgreSQL metadata is missing');
      let next = Number(metaRes.rows[0].next_seq);
      candidateNextId = Math.max(candidateNextId, Number(metaRes.rows[0].next_id));
      const state = await PgCommitState.read(client, this.sessionId, batches);
      const pending = new PgPendingWrites();
      for (const writes of batches) {
        const checked = await this.checkBatch(client, state, pending, writes);
        if (checked.kind === 'refused') {
          refused = { error: checked.refused };
          break;
        }
        const seq = seqFromNumber(next++);
        state.apply(writes, checked.actions, seq);
        pending.add(writes, checked.actions, seq, state);
        seqs.push(seq);
        candidateNextId = Math.max(candidateNextId, this.candidateNextId(writes));
      }
      await pending.flush(client, this.sessionId);
      if (seqs.length > 0) {
        await client.query(
          'UPDATE durable_metadata SET next_id = $2, next_seq = $3, updated_at = NOW() WHERE session_id = $1',
          [this.sessionId, String(Math.max(Number(metaRes.rows[0].next_id), candidateNextId)), next],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    this.nextId = Math.max(this.nextId, candidateNextId);
    for (const [index, seq] of seqs.entries()) receive(index, seq);
    return refused === undefined
      ? { kind: 'stored', stored: seqs.length }
      : { kind: 'refused', stored: seqs.length, refused: refused.error };
  }

  async checkBatch(client, state, pending, writes) {
    let actions;
    try {
      actions = prepareDocumentActions(writes);
      state.check(writes, actions);
    } catch (error) {
      return { kind: 'refused', refused: error };
    }
    if (![...actions.values()].some((action) => action.copy !== undefined)) return { kind: 'ok', actions };
    await pending.flush(client, this.sessionId);
    const calls = { failed: false };
    const watchedQuery = async (sql, params) => {
      try {
        return await client.query(sql, params);
      } catch (error) {
        calls.failed = true;
        throw error;
      }
    };
    try {
      await this.resolveCopies(watchedQuery, actions);
    } catch (error) {
      if (calls.failed) throw error;
      return { kind: 'refused', refused: error };
    }
    return { kind: 'ok', actions };
  }

  async mintId() {
    this.assertOpen();
    if (!Number.isSafeInteger(this.nextId)) throw new Error('ID space is exhausted');
    return idFromNumber(this.nextId++);
  }

  async conversation(id, _context) {
    this.assertOpen();
    const res = await this.pool.query(
      'SELECT record FROM durable_conversations WHERE session_id = $1 AND id = $2',
      [this.sessionId, id],
    );
    return res.rows.length === 0 ? undefined : parseJson(res.rows[0].record);
  }

  async scanConversations(query, limit, cursor, _context) {
    this.assertOpen();
    const start = scanStart(query.order, cursor, 'ascending');
    const scan = scanSql(start);
    const clauses = ['session_id = $1', `id ${scan.op} $2`];
    const params = [this.sessionId, scan.param];
    if (query.ownerConversationId !== undefined) {
      params.push(query.ownerConversationId);
      clauses.push(`owner_conversation_id = $${params.length}`);
    }
    if (query.ownerTaskId !== undefined) {
      params.push(query.ownerTaskId);
      clauses.push(`owner_task_id = $${params.length}`);
    }
    params.push(limit + 1);
    const res = await this.pool.query(
      `SELECT record FROM durable_conversations WHERE ${clauses.join(' AND ')} ORDER BY id ${scan.direction} LIMIT $${params.length}`,
      params,
    );
    return page(res.rows.map((row) => parseJson(row.record)), limit, start.order);
  }

  entry(idOrConversationId, idOrContext, context) {
    return this.admitRead(() => this.readEntry(idOrConversationId, idOrContext, context));
  }

  findLatestHeadMarker(conversationId, atOrBeforeEntryId, _context) {
    return this.admitRead(() => this.readLatestHeadMarker(conversationId, atOrBeforeEntryId));
  }

  scanEntries(query, limit, cursor, _context) {
    return this.admitRead(() => this.readEntries(query, limit, cursor));
  }

  async readEntry(idOrConversationId, idOrContext, context) {
    const id = context === undefined
      ? idFromNumber(idOrConversationId)
      : typeof idOrContext === 'number'
        ? idFromNumber(idOrContext)
        : undefined;
    if (id === undefined) throw new StorageRequestError('Storage.entry() requires an entry ID');
    let conversation;
    if (context !== undefined) {
      const conversationId = idFromNumber(idOrConversationId);
      conversation = await this.readConversation(conversationId);
      if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${conversationId}`);
    }
    const res = await this.pool.query(
      'SELECT record, commit_seq FROM durable_entries WHERE session_id = $1 AND id = $2',
      [this.sessionId, id],
    );
    if (res.rows.length === 0) return undefined;
    const row = res.rows[0];
    const entry = parseJson(row.record);
    if (conversation !== undefined) {
      let upperEntryId = Number.POSITIVE_INFINITY;
      while (conversation.id !== entry.conversationId) {
        if (conversation.parent === undefined) return undefined;
        upperEntryId = Math.min(upperEntryId, conversation.parent.at);
        conversation = await this.readConversation(conversation.parent.conversationId);
      }
      if (entry.id > upperEntryId) return undefined;
    }
    return { entry, commitSeq: seqFromNumber(row.commit_seq) };
  }

  async readLatestHeadMarker(conversationId, atOrBeforeEntryId) {
    let conversation = await this.readConversation(conversationId);
    if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${conversationId}`);
    let upper = atOrBeforeEntryId;
    while (true) {
      const res = upper === undefined
        ? await this.pool.query(
            `SELECT record FROM durable_entries
             WHERE session_id = $1 AND conversation_id = $2 AND head IS NOT NULL
             ORDER BY id DESC LIMIT 1`,
            [this.sessionId, conversation.id],
          )
        : await this.pool.query(
            `SELECT record FROM durable_entries
             WHERE session_id = $1 AND conversation_id = $2 AND head IS NOT NULL AND id <= $3
             ORDER BY id DESC LIMIT 1`,
            [this.sessionId, conversation.id, upper],
          );
      if (res.rows.length > 0) return parseJson(res.rows[0].record);
      if (conversation.parent === undefined) return undefined;
      upper = upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
      conversation = await this.readConversation(conversation.parent.conversationId);
    }
  }

  async readEntries(query, limit, cursor) {
    const { order, after } = scanStart(query.order, cursor, 'descending');
    if (order === 'ascending') return this.readEntriesAscending(query, limit, after);
    let conversation = await this.readConversation(query.conversationId);
    if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`);
    let upper = query.maxEntryId;
    if (after !== undefined) upper = Math.min(upper ?? Number.MAX_SAFE_INTEGER, after - 1);
    const values = [];
    while (true) {
      const clauses = ['session_id = $1', 'conversation_id = $2'];
      const params = [this.sessionId, conversation.id];
      if (query.minEntryId !== undefined) {
        params.push(query.minEntryId);
        clauses.push(`id >= $${params.length}`);
      }
      if (upper !== undefined) {
        params.push(upper);
        clauses.push(`id <= $${params.length}`);
      }
      params.push(limit + 1 - values.length);
      const res = await this.pool.query(
        `SELECT record FROM durable_entries WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT $${params.length}`,
        params,
      );
      values.push(...res.rows.map((row) => parseJson(row.record)));
      if (values.length > limit || conversation.parent === undefined) break;
      upper = upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
      if (query.minEntryId !== undefined && upper < query.minEntryId) break;
      conversation = await this.readConversation(conversation.parent.conversationId);
    }
    return page(values, limit, 'descending');
  }

  async readEntriesAscending(query, limit, after) {
    const segments = [];
    let conversation = await this.readConversation(query.conversationId);
    if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`);
    let upper = query.maxEntryId;
    while (true) {
      segments.push({ conversationId: conversation.id, upper });
      if (conversation.parent === undefined) break;
      upper = upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
      if (query.minEntryId !== undefined && upper < query.minEntryId) break;
      conversation = await this.readConversation(conversation.parent.conversationId);
    }
    let lower = query.minEntryId;
    if (after !== undefined) lower = Math.max(lower ?? after + 1, after + 1);
    const values = [];
    for (const segment of segments.reverse()) {
      const clauses = ['session_id = $1', 'conversation_id = $2'];
      const params = [this.sessionId, segment.conversationId];
      if (lower !== undefined) {
        params.push(lower);
        clauses.push(`id >= $${params.length}`);
      }
      if (segment.upper !== undefined) {
        params.push(segment.upper);
        clauses.push(`id <= $${params.length}`);
      }
      params.push(limit + 1 - values.length);
      const res = await this.pool.query(
        `SELECT record FROM durable_entries WHERE ${clauses.join(' AND ')} ORDER BY id ASC LIMIT $${params.length}`,
        params,
      );
      values.push(...res.rows.map((row) => parseJson(row.record)));
      if (values.length > limit) break;
    }
    return page(values, limit, 'ascending');
  }

  async task(id, _context) {
    this.assertOpen();
    const res = await this.pool.query(
      'SELECT record FROM durable_tasks WHERE session_id = $1 AND id = $2',
      [this.sessionId, id],
    );
    return res.rows.length === 0 ? undefined : parseJson(res.rows[0].record);
  }

  async scanTasks(query, limit, cursor, _context) {
    this.assertOpen();
    const start = scanStart(query.order, cursor, 'ascending');
    const scan = scanSql(start);
    const clauses = ['session_id = $1', `id ${scan.op} $2`];
    const params = [this.sessionId, scan.param];
    if (query.conversationId !== undefined) {
      params.push(query.conversationId);
      clauses.push(`conversation_id = $${params.length}`);
    }
    if (query.kind !== undefined) {
      params.push(encodeIndexedString(query.kind));
      clauses.push(`kind = $${params.length}`);
    }
    if (query.status !== undefined) {
      params.push(query.status);
      clauses.push(`status = $${params.length}`);
    }
    if (query.abortRequested !== undefined) {
      params.push(query.abortRequested ? 1 : 0);
      clauses.push(`abort_requested = $${params.length}`);
    }
    if (query.background !== undefined) {
      params.push(query.background ? 1 : 0);
      clauses.push(`background = $${params.length}`);
    }
    params.push(limit + 1);
    const res = await this.pool.query(
      `SELECT record FROM durable_tasks WHERE ${clauses.join(' AND ')} ORDER BY id ${scan.direction} LIMIT $${params.length}`,
      params,
    );
    return page(res.rows.map((row) => parseJson(row.record)), limit, start.order);
  }

  async submission(id, _context) {
    this.assertOpen();
    const res = await this.pool.query(
      'SELECT record FROM durable_submissions WHERE session_id = $1 AND id = $2',
      [this.sessionId, id],
    );
    return res.rows.length === 0 ? undefined : parseJson(res.rows[0].record);
  }

  async scanSubmissions(query, limit, cursor, _context) {
    this.assertOpen();
    const start = scanStart(query.order, cursor, 'ascending');
    const scan = scanSql(start);
    const clauses = ['session_id = $1', `id ${scan.op} $2`];
    const params = [this.sessionId, scan.param];
    if (query.conversationId !== undefined) {
      params.push(query.conversationId);
      clauses.push(`conversation_id = $${params.length}`);
    }
    if (query.status !== undefined) {
      params.push(query.status);
      clauses.push(`status = $${params.length}`);
    }
    params.push(limit + 1);
    const res = await this.pool.query(
      `SELECT record FROM durable_submissions WHERE ${clauses.join(' AND ')} ORDER BY id ${scan.direction} LIMIT $${params.length}`,
      params,
    );
    return page(res.rows.map((row) => parseJson(row.record)), limit, start.order);
  }

  async submissionByRequest(conversationId, requestId, _context) {
    this.assertOpen();
    const res = await this.pool.query(
      'SELECT record FROM durable_submissions WHERE session_id = $1 AND conversation_id = $2 AND request_id = $3',
      [this.sessionId, conversationId, encodeIndexedString(requestId)],
    );
    return res.rows.length === 0 ? undefined : parseJson(res.rows[0].record);
  }

  async findDocument(address, at, _context) {
    this.assertOpen();
    const parts = addressParts(address);
    const params = [this.sessionId, parts.kind, parts.scopeKind, parts.ownerId, parts.family, parts.keyValue];
    const sql = at === 'current'
      ? `SELECT record FROM durable_documents
         WHERE session_id = $1 AND kind = $2 AND scope_kind = $3 AND owner_id = $4 AND family = $5 AND key_value = $6
         AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1`
      : `SELECT record FROM durable_documents
         WHERE session_id = $1 AND kind = $2 AND scope_kind = $3 AND owner_id = $4 AND family = $5 AND key_value = $6
         AND created_at <= $7 AND (retired_at IS NULL OR retired_at > $7)
         ORDER BY created_at DESC LIMIT 1`;
    if (at !== 'current') params.push(at);
    const res = await this.pool.query(sql, params);
    return res.rows.length === 0 ? undefined : parseJson(res.rows[0].record);
  }

  document(id, at, _context) {
    return this.admitRead(async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await this.materializeDocument((sql, params) => client.query(sql, params), id, at);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    });
  }

  async scanDocuments(query, limit, cursor, _context) {
    this.assertOpen();
    const scope = scopeColumns(query.scope);
    const clauses = ['session_id = $1', 'scope_kind = $2', 'owner_id = $3', 'id > $4'];
    const params = [this.sessionId, scope.scopeKind, scope.ownerId, cursorId(cursor) ?? -1];
    if (query.kind !== undefined) {
      params.push(encodeIndexedString(query.kind));
      clauses.push(`kind = $${params.length}`);
    }
    if (query.at === 'current') {
      clauses.push('retired_at IS NULL');
    } else {
      params.push(query.at);
      clauses.push(`created_at <= $${params.length}`, `(retired_at IS NULL OR retired_at > $${params.length})`);
    }
    params.push(limit + 1);
    const res = await this.pool.query(
      `SELECT record FROM durable_documents WHERE ${clauses.join(' AND ')} ORDER BY id LIMIT $${params.length}`,
      params,
    );
    return page(res.rows.map((row) => parseJson(row.record)), limit);
  }

  close(_context) {
    if (this.closing === undefined) {
      this.closed = true;
      this.closing = this.drainReads();
    }
    return this.closing;
  }

  async drainReads() {
    if (this.admittedReads > 0) {
      await new Promise((resolve) => {
        this.readsDrained = resolve;
      });
    }
  }

  async admitRead(read) {
    this.assertOpen();
    this.admittedReads++;
    try {
      return await read();
    } finally {
      if (--this.admittedReads === 0) this.readsDrained?.();
    }
  }

  async readConversation(id) {
    const res = await this.pool.query(
      'SELECT record FROM durable_conversations WHERE session_id = $1 AND id = $2',
      [this.sessionId, id],
    );
    return res.rows.length === 0 ? undefined : parseJson(res.rows[0].record);
  }

  async materializeDocument(queryFn, id, at) {
    const docRes = await queryFn(
      'SELECT record FROM durable_documents WHERE session_id = $1 AND id = $2',
      [this.sessionId, id],
    );
    if (docRes.rows.length === 0) return undefined;
    const record = parseJson(docRes.rows[0].record);
    if (at !== 'current' && isCurrentOnly(record)) {
      throw new StorageRequestError(`Document ${id} does not retain historical content`);
    }
    if (!isAliveAt(record, at)) return undefined;
    const upper = at === 'current' ? Number.MAX_SAFE_INTEGER : at;
    const baseRes = await queryFn(
      `SELECT seq, kind, version, content FROM durable_document_revisions
       WHERE session_id = $1 AND document_id = $2 AND kind = 'base' AND seq <= $3
       ORDER BY seq DESC LIMIT 1`,
      [this.sessionId, id, upper],
    );
    if (baseRes.rows.length === 0) throw new Error(`Document ${id} is missing a required base`);
    const base = baseRes.rows[0];
    let value = parseJson(base.content);
    const tailRes = await queryFn(
      `SELECT seq, kind, version, content FROM durable_document_revisions
       WHERE session_id = $1 AND document_id = $2 AND seq > $3 AND seq <= $4
       ORDER BY seq`,
      [this.sessionId, id, base.seq, upper],
    );
    for (const revision of tailRes.rows) {
      if (revision.kind !== 'delta' || revision.version !== base.version) {
        throw new Error(`Document ${id} crosses a stored version boundary without a base`);
      }
      value = apply(value, parseJson(revision.content));
    }
    return { record, version: base.version, value, deltasSinceBase: tailRes.rows.length };
  }

  candidateNextId(writes) {
    let nextId = this.nextId;
    for (const write of writes) {
      const id = claimOf(write)?.id;
      if (id !== undefined) nextId = Math.max(nextId, id + 1);
    }
    return nextId;
  }

  async resolveCopies(queryFn, actions) {
    for (const [id, action] of actions) {
      if (action.copy === undefined) continue;
      try {
        const stored = await this.materializeDocument(queryFn, action.copy.id, action.copy.at);
        if (stored === undefined) throw new Error(`Fork source document ${action.copy.id} cannot be read`);
        const create = action.create;
        if (
          stored.record.scope.kind !== 'conversation' ||
          create.scope.kind !== 'conversation' ||
          stored.record.kind !== create.kind ||
          stored.record.key !== create.key ||
          stored.record.history !== create.history ||
          stored.record.fork !== create.fork
        ) {
          throw new Error(`Fork source document ${action.copy.id} does not match the copied record`);
        }
        action.content = { kind: 'base', version: stored.version, value: stored.value };
      } catch (error) {
        throw new Error(`Document copy ${id} was rejected`, { cause: error });
      }
    }
  }

  assertOpen() {
    if (this.closed) throw new Error('PgStorage is closed');
  }
}

export async function openPgSessionStorage(pool, sessionId, options = {}) {
  const cleanSessionId = String(sessionId || '').trim();
  if (!cleanSessionId) throw new Error('sessionId is required');
  if (options.ensureSchema !== false) {
    await ensurePgSchema(pool);
  }
  const hasScope = options.scopeKey !== undefined;
  const scopeKey = hasScope ? String(options.scopeKey || '') : null;
  await pool.query(
    `INSERT INTO durable_metadata (session_id, next_id, next_seq, scope_key)
     VALUES ($1, '2', 1, $2)
     ON CONFLICT (session_id) DO NOTHING`,
    [cleanSessionId, scopeKey],
  );
  const res = await pool.query('SELECT next_id, next_seq, scope_key FROM durable_metadata WHERE session_id = $1', [cleanSessionId]);
  if (res.rows.length === 0) throw new Error('Durable PostgreSQL metadata is missing');
  if (hasScope && res.rows[0].scope_key !== null && res.rows[0].scope_key !== scopeKey) {
    throw Object.assign(new Error('session_id_conflict'), { reason: 'session_id_conflict', status: 409 });
  }
  return new PgStorage(pool, cleanSessionId, Number(res.rows[0].next_id));
}

export const {
  pgGetSessionMeta,
  pgCreateSessionMeta,
  pgUpdateSessionMeta,
  pgListScopeSessions,
  pgReadCurrentPointer,
  pgSetCurrentPointer,
  pgClearCurrentPointer,
  pgForkSessionData,
  pgDeleteSession,
  pgSwapStagedSession,
} = createPgSessionHelpers(ensurePgSchema);
