// PostgreSQL session metadata, current-session pointer, fork, and deletion queries over the shared 8-table schema.

function rowToSessionMeta(row) {
  if (!row) return null;
  let forkedFrom;
  if (row.forked_from) {
    try { forkedFrom = JSON.parse(row.forked_from); } catch { forkedFrom = undefined; }
  }
  return {
    sessionId: row.session_id,
    scopeKey: row.scope_key || '',
    canvasId: row.canvas_id || '',
    handoffSourceId: row.handoff_source_id || '',
    version: row.durable_version || '',
    conversationId: row.conversation_id != null ? Number(row.conversation_id) : undefined,
    ...(forkedFrom ? { forkedFrom } : {}),
    isCurrent: Boolean(row.is_current),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || ''),
  };
}

export function createPgSessionHelpers(ensurePgSchema) {
  async function pgGetSessionMeta(pool, scopeKey, sessionId) {
    await ensurePgSchema(pool);
    const res = await pool.query(
      `SELECT session_id, scope_key, canvas_id, handoff_source_id, durable_version, conversation_id, forked_from, is_current, created_at
       FROM durable_metadata WHERE session_id = $1 AND scope_key = $2`,
      [sessionId, scopeKey],
    );
    return rowToSessionMeta(res.rows[0]);
  }

  async function pgCreateSessionMeta(pool, { sessionId, scopeKey, canvasId, handoffSourceId = '', durableVersion }) {
    await ensurePgSchema(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT session_id, scope_key, canvas_id, handoff_source_id, durable_version, conversation_id, forked_from, is_current, created_at
         FROM durable_metadata WHERE session_id = $1 FOR UPDATE`,
        [sessionId],
      );
      if (existing.rows.length > 0) {
        const meta = rowToSessionMeta(existing.rows[0]);
        await client.query('COMMIT');
        if (meta.scopeKey !== scopeKey || meta.canvasId !== canvasId) {
          throw Object.assign(new Error('session_id_conflict'), { reason: 'session_id_conflict', status: 409 });
        }
        return { created: false, meta };
      }
      const inserted = await client.query(
        `INSERT INTO durable_metadata (session_id, next_id, next_seq, scope_key, canvas_id, handoff_source_id, durable_version)
         VALUES ($1, '2', 1, $2, $3, $4, $5)
         RETURNING session_id, scope_key, canvas_id, handoff_source_id, durable_version, conversation_id, forked_from, is_current, created_at`,
        [sessionId, scopeKey, canvasId, handoffSourceId || '', durableVersion],
      );
      await client.query('COMMIT');
      return { created: true, meta: rowToSessionMeta(inserted.rows[0]) };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function pgUpdateSessionMeta(pool, sessionId, { scopeKey = undefined, conversationId, forkedFrom } = {}) {
    await ensurePgSchema(pool);
    await pool.query(
      `UPDATE durable_metadata
       SET conversation_id = COALESCE($2, conversation_id),
           forked_from = COALESCE($3, forked_from),
           updated_at = NOW()
       WHERE session_id = $1 AND ($4::text IS NULL OR scope_key = $4)`,
      [sessionId, conversationId ?? null, forkedFrom ? JSON.stringify(forkedFrom) : null, scopeKey ?? null],
    );
  }

  async function pgListScopeSessions(pool, scopeKey, durableVersion) {
    await ensurePgSchema(pool);
    const res = await pool.query(
      `SELECT session_id, scope_key, canvas_id, handoff_source_id, durable_version, conversation_id, forked_from, is_current, created_at
       FROM durable_metadata
       WHERE scope_key = $1 AND durable_version = $2
       ORDER BY created_at DESC`,
      [scopeKey, durableVersion],
    );
    return res.rows.map(rowToSessionMeta);
  }

  async function pgReadCurrentPointer(pool, scopeKey) {
    await ensurePgSchema(pool);
    const res = await pool.query(
      'SELECT session_id FROM durable_metadata WHERE scope_key = $1 AND is_current = TRUE LIMIT 1',
      [scopeKey],
    );
    return res.rows[0]?.session_id || '';
  }

  async function pgSetCurrentPointer(pool, scopeKey, sessionId) {
    await ensurePgSchema(pool);
    await pool.query(
      'UPDATE durable_metadata SET is_current = (session_id = $2), updated_at = NOW() WHERE scope_key = $1',
      [scopeKey, sessionId],
    );
  }

  async function pgClearCurrentPointer(pool, scopeKey) {
    await ensurePgSchema(pool);
    await pool.query(
      'UPDATE durable_metadata SET is_current = FALSE, updated_at = NOW() WHERE scope_key = $1 AND is_current = TRUE',
      [scopeKey],
    );
  }

  async function pgForkSessionData(pool, { srcSessionId, dstSessionId, scopeKey, canvasId, durableVersion }) {
    await ensurePgSchema(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const srcMeta = await client.query(
        'SELECT next_id, next_seq FROM durable_metadata WHERE session_id = $1 FOR UPDATE',
        [srcSessionId],
      );
      if (srcMeta.rows.length === 0) throw new Error('session_not_found');
      await client.query(
        `INSERT INTO durable_metadata (session_id, next_id, next_seq, scope_key, canvas_id, handoff_source_id, durable_version)
         VALUES ($1, $2, $3, $4, $5, '', $6)`,
        [dstSessionId, srcMeta.rows[0].next_id, srcMeta.rows[0].next_seq, scopeKey, canvasId, durableVersion],
      );
      await client.query(
        `INSERT INTO durable_record_ids (session_id, id, record_type)
         SELECT $2, id, record_type FROM durable_record_ids WHERE session_id = $1`,
        [srcSessionId, dstSessionId],
      );
      await client.query(
        `INSERT INTO durable_conversations (session_id, id, owner_conversation_id, owner_task_id, record)
         SELECT $2, id, owner_conversation_id, owner_task_id, record FROM durable_conversations WHERE session_id = $1`,
        [srcSessionId, dstSessionId],
      );
      await client.query(
        `INSERT INTO durable_entries (session_id, id, conversation_id, head, commit_seq, record)
         SELECT $2, id, conversation_id, head, commit_seq, record FROM durable_entries WHERE session_id = $1`,
        [srcSessionId, dstSessionId],
      );
      await client.query(
        `INSERT INTO durable_tasks (session_id, id, conversation_id, kind, status, abort_requested, background, record)
         SELECT $2, id, conversation_id, kind, status, abort_requested, background, record FROM durable_tasks WHERE session_id = $1`,
        [srcSessionId, dstSessionId],
      );
      await client.query(
        `INSERT INTO durable_submissions (session_id, id, conversation_id, request_id, status, record)
         SELECT $2, id, conversation_id, request_id, status, record FROM durable_submissions WHERE session_id = $1`,
        [srcSessionId, dstSessionId],
      );
      await client.query(
        `INSERT INTO durable_documents
           (session_id, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record)
         SELECT $2, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record
         FROM durable_documents WHERE session_id = $1`,
        [srcSessionId, dstSessionId],
      );
      await client.query(
        `INSERT INTO durable_document_revisions (session_id, document_id, seq, kind, version, content)
         SELECT $2, document_id, seq, kind, version, content FROM durable_document_revisions WHERE session_id = $1`,
        [srcSessionId, dstSessionId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function pgDeleteSession(pool, scopeKey, sessionId) {
    await ensurePgSchema(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const deleted = await client.query(
        'DELETE FROM durable_metadata WHERE session_id = $1 AND ($2::text IS NULL OR scope_key = $2) RETURNING session_id',
        [sessionId, scopeKey ?? null],
      );
      if (deleted.rows.length === 0) {
        await client.query('COMMIT');
        return false;
      }
      for (const table of [
        'durable_document_revisions',
        'durable_documents',
        'durable_submissions',
        'durable_tasks',
        'durable_entries',
        'durable_conversations',
        'durable_record_ids',
      ]) {
        await client.query(`DELETE FROM ${table} WHERE session_id = $1`, [sessionId]);
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function pgSwapStagedSession(pool, {
    stagingSessionId,
    targetSessionId,
    scopeKey,
    canvasId,
    durableVersion,
    conversationId = null,
    forkedFrom = null,
  }) {
    await ensurePgSchema(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        `SELECT session_id, scope_key, canvas_id, is_current
         FROM durable_metadata
         WHERE session_id = ANY($1::text[])
         ORDER BY session_id ASC
         FOR UPDATE`,
        [[stagingSessionId, targetSessionId]],
      );
      const stagingRow = locked.rows.find((row) => row.session_id === stagingSessionId);
      const targetRow = locked.rows.find((row) => row.session_id === targetSessionId);
      if (!stagingRow) throw new Error('staged_session_missing');
      if (targetRow && ((targetRow.scope_key || '') !== scopeKey || (targetRow.canvas_id || '') !== canvasId)) {
        throw Object.assign(new Error('session_id_conflict'), { reason: 'session_id_conflict', status: 409 });
      }
      const wasCurrent = Boolean(targetRow?.is_current);
      const childTables = [
        'durable_document_revisions',
        'durable_documents',
        'durable_submissions',
        'durable_tasks',
        'durable_entries',
        'durable_conversations',
        'durable_record_ids',
      ];
      if (targetRow) {
        for (const table of childTables) {
          await client.query(`DELETE FROM ${table} WHERE session_id = $1`, [targetSessionId]);
        }
        await client.query('DELETE FROM durable_metadata WHERE session_id = $1', [targetSessionId]);
      }
      for (const table of childTables) {
        await client.query(`UPDATE ${table} SET session_id = $2 WHERE session_id = $1`, [stagingSessionId, targetSessionId]);
      }
      await client.query(
        `UPDATE durable_metadata
         SET session_id = $2,
             durable_version = $3,
             conversation_id = COALESCE($4, conversation_id),
             forked_from = $5,
             is_current = $6,
             updated_at = NOW()
         WHERE session_id = $1`,
        [
          stagingSessionId,
          targetSessionId,
          durableVersion,
          conversationId ?? null,
          forkedFrom ? JSON.stringify(forkedFrom) : null,
          wasCurrent,
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return {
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
  };
}
