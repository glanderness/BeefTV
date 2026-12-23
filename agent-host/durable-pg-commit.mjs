// PostgreSQL commit-state validation & batched UNNEST flushing helpers for Pi Durable.

const parseJson = (value) => JSON.parse(value);
const encodeJson = (value) => JSON.stringify(value);
// Pi Durable 1.8.0+ stores indexed strings (task kinds, request IDs, document kinds and keys) as plain text.
const encodeIndexedString = (value) => value;

const scopeColumns = (scope) => {
  switch (scope.kind) {
    case 'session':
      return { scopeKind: 'session', ownerId: 0 };
    case 'conversation':
      return { scopeKind: 'conversation', ownerId: scope.conversationId };
    case 'task':
      return { scopeKind: 'task', ownerId: scope.taskId };
  }
};

const addressParts = (address) => {
  const scope = scopeColumns(address.scope);
  return {
    kind: encodeIndexedString(address.kind),
    ...scope,
    family: address.key === undefined ? 0 : 1,
    keyValue: encodeIndexedString(address.key ?? ''),
  };
};

const addressColumnsKey = (kind, scopeKind, ownerId, family, keyValue) =>
  JSON.stringify([kind, scopeKind, ownerId, family, keyValue]);

const addressKey = (address) => {
  const parts = addressParts(address);
  return addressColumnsKey(parts.kind, parts.scopeKind, parts.ownerId, parts.family, parts.keyValue);
};

const isCurrentOnly = (record) => record.scope.kind !== 'conversation' || record.history === 'latest';

function documentRow(record) {
  const parts = addressParts(record);
  return [
    record.id,
    parts.kind,
    parts.family,
    parts.keyValue,
    parts.scopeKind,
    parts.ownerId,
    record.createdAt,
    record.retiredAt ?? null,
    encodeJson(record),
  ];
}

const claimOf = (write) => {
  switch (write.type) {
    case 'conversation':
    case 'entry':
    case 'task':
    case 'submission':
      return { id: write.value.id, table: write.type };
    case 'document.create':
    case 'document.copy':
      return { id: write.record.id, table: 'document' };
    case 'document.change':
    case 'document.retire':
      return undefined;
  }
};

function prepareDocumentActions(writes) {
  const actions = new Map();
  for (const write of writes) {
    if (
      write.type !== 'document.create' &&
      write.type !== 'document.copy' &&
      write.type !== 'document.change' &&
      write.type !== 'document.retire'
    ) {
      continue;
    }
    const id = write.type === 'document.create' || write.type === 'document.copy' ? write.record.id : write.id;
    let action = actions.get(id);
    if (action === undefined) {
      action = { retire: false };
      actions.set(id, action);
    }
    switch (write.type) {
      case 'document.create':
        if (action.create !== undefined || action.content !== undefined || action.copy !== undefined) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.create = write.record;
        action.content = write.content;
        break;
      case 'document.copy':
        if (action.create !== undefined || action.content !== undefined || action.copy !== undefined) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.create = write.record;
        action.copy = write.source;
        break;
      case 'document.change':
        if (action.content !== undefined || action.copy !== undefined) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.content = write.content;
        break;
      case 'document.retire':
        if (action.retire) throw new Error(`Document ${id} is retired more than once`);
        action.retire = true;
        break;
    }
  }
  return actions;
}

class PgCommitState {
  #recordIds;
  #documents;
  #versions;
  #current;

  constructor(recordIds, documents, versions, current) {
    this.#recordIds = recordIds;
    this.#documents = documents;
    this.#versions = versions;
    this.#current = current;
  }

  static async read(client, sessionId, batches) {
    const ids = new Set();
    const documentIds = new Set();
    const deltaIds = new Set();
    const addresses = new Map();
    for (const writes of batches) {
      for (const write of writes) {
        const claim = claimOf(write);
        if (claim !== undefined) ids.add(claim.id);
        switch (write.type) {
          case 'document.create':
          case 'document.copy':
            documentIds.add(write.record.id);
            addresses.set(addressKey(write.record), addressParts(write.record));
            break;
          case 'document.change':
            documentIds.add(write.id);
            if (write.content.kind === 'delta') deltaIds.add(write.id);
            break;
          case 'document.retire':
            documentIds.add(write.id);
            break;
          default:
            break;
        }
      }
    }

    const recordIds = new Map();
    if (ids.size > 0) {
      const res = await client.query(
        'SELECT id, record_type FROM durable_record_ids WHERE session_id = $1 AND id = ANY($2::bigint[])',
        [sessionId, [...ids]],
      );
      for (const row of res.rows) {
        recordIds.set(row.id, row.record_type);
      }
    }

    const documents = new Map();
    if (documentIds.size > 0) {
      const res = await client.query(
        'SELECT record FROM durable_documents WHERE session_id = $1 AND id = ANY($2::bigint[])',
        [sessionId, [...documentIds]],
      );
      for (const row of res.rows) {
        const record = parseJson(row.record);
        documents.set(record.id, record);
      }
    }

    const versions = new Map();
    if (deltaIds.size > 0) {
      const res = await client.query(
        `SELECT requested.document_id, (
           SELECT version FROM durable_document_revisions
           WHERE session_id = $1 AND document_id = requested.document_id
           ORDER BY seq DESC LIMIT 1
         ) AS version
         FROM UNNEST($2::bigint[]) AS requested(document_id)`,
        [sessionId, [...deltaIds]],
      );
      for (const row of res.rows) {
        if (row.version !== null) versions.set(row.document_id, Number(row.version));
      }
    }

    const current = new Map();
    for (const key of addresses.keys()) current.set(key, undefined);
    if (addresses.size > 0) {
      const parts = [...addresses.values()];
      const res = await client.query(
        `SELECT d.id, d.kind, d.scope_kind, d.owner_id, d.family, d.key_value
         FROM UNNEST($2::text[], $3::text[], $4::bigint[], $5::smallint[], $6::text[])
              AS a(kind, scope_kind, owner_id, family, key_value)
         JOIN durable_documents AS d
           ON d.session_id = $1
          AND d.kind = a.kind
          AND d.scope_kind = a.scope_kind
          AND d.owner_id = a.owner_id
          AND d.family = a.family
          AND d.key_value = a.key_value
         WHERE d.retired_at IS NULL`,
        [
          sessionId,
          parts.map((p) => p.kind),
          parts.map((p) => p.scopeKind),
          parts.map((p) => p.ownerId),
          parts.map((p) => p.family),
          parts.map((p) => p.keyValue),
        ],
      );
      for (const row of res.rows) {
        current.set(addressColumnsKey(row.kind, row.scope_kind, row.owner_id, row.family, row.key_value), row.id);
      }
    }

    return new PgCommitState(recordIds, documents, versions, current);
  }

  check(writes, actions) {
    this.#checkIds(writes);
    this.#checkDocuments(actions);
  }

  apply(writes, actions, seq) {
    for (const write of writes) {
      const claim = claimOf(write);
      if (claim !== undefined) this.#recordIds.set(claim.id, claim.table);
    }
    for (const [id, action] of actions) {
      if (action.create !== undefined) {
        const record = { ...action.create, createdAt: seq, ...(action.retire ? { retiredAt: seq } : {}) };
        this.#documents.set(id, record);
        if (!action.retire) this.#current.set(addressKey(record), id);
      } else if (action.retire) {
        const record = { ...this.#documents.get(id), retiredAt: seq };
        this.#documents.set(id, record);
        const key = addressKey(record);
        if (this.#current.get(key) === id) this.#current.set(key, undefined);
      }
      if (action.content !== undefined) this.#versions.set(id, action.content.version);
    }
  }

  document(id) {
    return this.#documents.get(id);
  }

  #checkIds(writes) {
    const claimed = new Map();
    for (const write of writes) {
      const claim = claimOf(write);
      if (claim === undefined) continue;
      const { id, table } = claim;
      const existing = this.#recordIds.get(id);
      const earlier = claimed.get(id);
      if (table === 'conversation' || table === 'entry' || table === 'document') {
        if (existing !== undefined) throw new Error(`ID ${id} already belongs to ${existing}`);
        if (earlier !== undefined) throw new Error(`ID ${id} is written more than once`);
      } else {
        if (existing !== undefined && existing !== table) throw new Error(`ID ${id} already belongs to ${existing}`);
        if (earlier !== undefined && earlier !== table) throw new Error(`ID ${id} is written as two record types`);
      }
      claimed.set(id, table);
    }
  }

  #checkDocuments(actions) {
    const liveCounts = new Map();
    for (const [id, action] of actions) {
      if (action.copy !== undefined && actions.has(action.copy.id)) {
        throw new Error(`Document copy ${id} source is changed in the copy batch`);
      }
      const existing = this.#documents.get(id);
      if (action.create === undefined && existing === undefined) throw new Error(`Unknown document: ${id}`);
      if (action.create !== undefined && existing !== undefined) throw new Error(`Document ${id} already exists`);
      if (existing?.retiredAt !== undefined) throw new Error(`Document ${id} is retired`);
      if (action.content?.kind === 'delta') {
        const previous = this.#versions.get(id);
        if (previous === undefined) throw new Error(`Document ${id} delta has no base`);
        if (previous !== action.content.version) throw new Error(`Document ${id} version transition requires a base`);
      }
      if (action.create === undefined && !action.retire) continue;
      const key = addressKey(action.create ?? existing);
      let live = liveCounts.get(key);
      if (live === undefined) live = this.#current.get(key) === undefined ? 0 : 1;
      if (action.retire && existing !== undefined) live--;
      if (action.create !== undefined && !action.retire) live++;
      liveCounts.set(key, live);
    }
    for (const live of liveCounts.values()) {
      if (live > 1) throw new Error('Document address already has a current incarnation');
    }
  }
}

class PgPendingWrites {
  #recordIds = new Map();
  #conversations = [];
  #entries = [];
  #tasks = new Map();
  #submissions = new Map();
  #documents = new Map();
  #cleared = new Set();
  #revisions = new Map();

  add(writes, actions, seq, state) {
    for (const write of writes) this.#addWrite(write, seq);
    for (const [id, action] of actions) this.#addDocument(id, action, seq, state.document(id));
  }

  #addWrite(write, seq) {
    const claim = claimOf(write);
    if (claim !== undefined) this.#recordIds.set(claim.id, claim.table);
    switch (write.type) {
      case 'conversation':
        this.#conversations.push([
          write.value.id,
          write.value.owner?.conversationId ?? null,
          write.value.owner?.taskId ?? null,
          encodeJson(write.value),
        ]);
        break;
      case 'entry':
        this.#entries.push([
          write.value.id,
          write.value.conversationId,
          write.value.head ?? null,
          seq,
          encodeJson(write.value),
        ]);
        break;
      case 'task':
        this.#tasks.set(write.value.id, [
          write.value.id,
          write.value.conversationId,
          encodeIndexedString(write.value.kind),
          write.value.state.status,
          write.value.abortRequested ? 1 : 0,
          write.value.background ? 1 : 0,
          encodeJson(write.value),
        ]);
        break;
      case 'submission':
        this.#submissions.set(write.value.id, [
          write.value.id,
          write.value.conversationId,
          write.value.requestId === undefined ? null : encodeIndexedString(write.value.requestId),
          write.value.status,
          encodeJson(write.value),
        ]);
        break;
      default:
        break;
    }
  }

  #addDocument(id, action, seq, record) {
    if (action.create !== undefined || action.retire) this.#documents.set(id, record);
    const content = action.content;
    if (content !== undefined) {
      if (content.kind === 'base' && isCurrentOnly(record)) this.#clear(id);
      const encoded = content.kind === 'base' ? encodeJson(content.value) : encodeJson(content.ops);
      let revisions = this.#revisions.get(id);
      if (revisions === undefined) {
        revisions = [];
        this.#revisions.set(id, revisions);
      }
      revisions.push([id, seq, content.kind, content.version, encoded]);
    }
    if (action.retire && isCurrentOnly(record)) this.#clear(id);
  }

  #clear(id) {
    this.#cleared.add(id);
    this.#revisions.delete(id);
  }

  async flush(client, sessionId) {
    if (this.#recordIds.size > 0) {
      const entries = [...this.#recordIds];
      await client.query(
        `INSERT INTO durable_record_ids (session_id, id, record_type)
         SELECT $1, u.id, u.record_type
         FROM UNNEST($2::bigint[], $3::text[]) AS u(id, record_type)
         ON CONFLICT (session_id, id) DO NOTHING`,
        [sessionId, entries.map(([id]) => id), entries.map(([, type]) => type)],
      );
    }
    if (this.#conversations.length > 0) {
      await client.query(
        `INSERT INTO durable_conversations (session_id, id, owner_conversation_id, owner_task_id, record)
         SELECT $1, u.id, u.owner_conversation_id, u.owner_task_id, u.record
         FROM UNNEST($2::bigint[], $3::bigint[], $4::bigint[], $5::text[])
              AS u(id, owner_conversation_id, owner_task_id, record)`,
        [
          sessionId,
          this.#conversations.map((r) => r[0]),
          this.#conversations.map((r) => r[1]),
          this.#conversations.map((r) => r[2]),
          this.#conversations.map((r) => r[3]),
        ],
      );
    }
    if (this.#entries.length > 0) {
      await client.query(
        `INSERT INTO durable_entries (session_id, id, conversation_id, head, commit_seq, record)
         SELECT $1, u.id, u.conversation_id, u.head, u.commit_seq, u.record
         FROM UNNEST($2::bigint[], $3::bigint[], $4::bigint[], $5::bigint[], $6::text[])
              AS u(id, conversation_id, head, commit_seq, record)`,
        [
          sessionId,
          this.#entries.map((r) => r[0]),
          this.#entries.map((r) => r[1]),
          this.#entries.map((r) => r[2]),
          this.#entries.map((r) => r[3]),
          this.#entries.map((r) => r[4]),
        ],
      );
    }
    if (this.#tasks.size > 0) {
      const rows = [...this.#tasks.values()];
      await client.query(
        `INSERT INTO durable_tasks (session_id, id, conversation_id, kind, status, abort_requested, background, record)
         SELECT $1, u.id, u.conversation_id, u.kind, u.status, u.abort_requested, u.background, u.record
         FROM UNNEST($2::bigint[], $3::bigint[], $4::text[], $5::text[], $6::smallint[], $7::smallint[], $8::text[])
              AS u(id, conversation_id, kind, status, abort_requested, background, record)
         ON CONFLICT (session_id, id) DO UPDATE SET
           conversation_id = EXCLUDED.conversation_id,
           kind = EXCLUDED.kind,
           status = EXCLUDED.status,
           abort_requested = EXCLUDED.abort_requested,
           background = EXCLUDED.background,
           record = EXCLUDED.record`,
        [
          sessionId,
          rows.map((r) => r[0]),
          rows.map((r) => r[1]),
          rows.map((r) => r[2]),
          rows.map((r) => r[3]),
          rows.map((r) => r[4]),
          rows.map((r) => r[5]),
          rows.map((r) => r[6]),
        ],
      );
    }
    if (this.#submissions.size > 0) {
      const rows = [...this.#submissions.values()];
      await client.query(
        `INSERT INTO durable_submissions (session_id, id, conversation_id, request_id, status, record)
         SELECT $1, u.id, u.conversation_id, u.request_id, u.status, u.record
         FROM UNNEST($2::bigint[], $3::bigint[], $4::text[], $5::text[], $6::text[])
              AS u(id, conversation_id, request_id, status, record)
         ON CONFLICT (session_id, id) DO UPDATE SET
           conversation_id = EXCLUDED.conversation_id,
           request_id = EXCLUDED.request_id,
           status = EXCLUDED.status,
           record = EXCLUDED.record`,
        [
          sessionId,
          rows.map((r) => r[0]),
          rows.map((r) => r[1]),
          rows.map((r) => r[2]),
          rows.map((r) => r[3]),
          rows.map((r) => r[4]),
        ],
      );
    }
    if (this.#documents.size > 0) {
      const rows = [...this.#documents.values()].map(documentRow);
      await client.query(
        `INSERT INTO durable_documents
           (session_id, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record)
         SELECT $1, u.id, u.kind, u.family, u.key_value, u.scope_kind, u.owner_id, u.created_at, u.retired_at, u.record
         FROM UNNEST($2::bigint[], $3::text[], $4::smallint[], $5::text[], $6::text[], $7::bigint[], $8::bigint[], $9::bigint[], $10::text[])
              AS u(id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record)
         ON CONFLICT (session_id, id) DO UPDATE SET
           retired_at = EXCLUDED.retired_at,
           record = EXCLUDED.record`,
        [
          sessionId,
          rows.map((r) => r[0]),
          rows.map((r) => r[1]),
          rows.map((r) => r[2]),
          rows.map((r) => r[3]),
          rows.map((r) => r[4]),
          rows.map((r) => r[5]),
          rows.map((r) => r[6]),
          rows.map((r) => r[7]),
          rows.map((r) => r[8]),
        ],
      );
    }
    if (this.#cleared.size > 0) {
      await client.query(
        'DELETE FROM durable_document_revisions WHERE session_id = $1 AND document_id = ANY($2::bigint[])',
        [sessionId, [...this.#cleared]],
      );
    }
    const revRows = [...this.#revisions.values()].flat();
    if (revRows.length > 0) {
      await client.query(
        `INSERT INTO durable_document_revisions (session_id, document_id, seq, kind, version, content)
         SELECT $1, u.document_id, u.seq, u.kind, u.version, u.content
         FROM UNNEST($2::bigint[], $3::bigint[], $4::text[], $5::integer[], $6::text[])
              AS u(document_id, seq, kind, version, content)`,
        [
          sessionId,
          revRows.map((r) => r[0]),
          revRows.map((r) => r[1]),
          revRows.map((r) => r[2]),
          revRows.map((r) => r[3]),
          revRows.map((r) => r[4]),
        ],
      );
    }
    this.#recordIds.clear();
    this.#conversations.length = 0;
    this.#entries.length = 0;
    this.#tasks.clear();
    this.#submissions.clear();
    this.#documents.clear();
    this.#cleared.clear();
    this.#revisions.clear();
  }
}

export {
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
};
