import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { createStorageConformance } from '@earendil-works/pi-durable/testing';
import pg from 'pg';
import {
  createPgStoragePool,
  ensurePgSchema,
  openPgSessionStorage,
  pgDeleteSession,
  pgForkSessionData,
} from './durable-pg-storage.mjs';

const CTX = BACKGROUND_CONTEXT;

function findPgBin(name) {
  const candidates = [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`];
  try {
    const pgRoot = '/usr/lib/postgresql';
    if (fs.existsSync(pgRoot)) {
      const versions = fs.readdirSync(pgRoot).sort().reverse();
      for (const ver of versions) candidates.push(path.join(pgRoot, ver, 'bin', name));
    }
  } catch {}
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function assertPartialDeepEqual(actual, expected) {
  if (expected === null || typeof expected !== 'object') {
    assert.deepStrictEqual(actual, expected);
    return;
  }
  assert.ok(actual && typeof actual === 'object', `Expected object, got ${typeof actual}`);
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), 'Expected array');
    assert.strictEqual(actual.length, expected.length);
    for (let i = 0; i < expected.length; i += 1) {
      assertPartialDeepEqual(actual[i], expected[i]);
    }
    return;
  }
  for (const [key, value] of Object.entries(expected)) {
    assertPartialDeepEqual(actual[key], value);
  }
}

const conformanceAssertions = {
  ok(value, message) {
    assert.ok(value, message);
  },
  strictEqual(actual, expected) {
    assert.strictEqual(actual, expected);
  },
  deepEqual(actual, expected) {
    assert.deepStrictEqual(actual, expected);
  },
  partialDeepEqual(actual, expected) {
    assertPartialDeepEqual(actual, expected);
  },
  greaterThan(actual, expected) {
    assert.ok(actual > expected, `Expected ${actual} > ${expected}`);
  },
  async rejects(operation, messageIncludes) {
    await assert.rejects(Promise.resolve(operation), (error) => {
      assert.ok(error instanceof Error, 'Expected Error instance');
      if (messageIncludes) {
        assert.ok(
          error.message.includes(messageIncludes),
          `Expected "${error.message}" to include "${messageIncludes}"`,
        );
      }
      return true;
    });
  },
};

const initdbBin = findPgBin('initdb');
const pgCtlBin = findPgBin('pg_ctl');
const requirePg = process.env.REQUIRE_PG_TESTS === '1';

if (!initdbBin || !pgCtlBin) {
  if (requirePg) {
    throw new Error('REQUIRE_PG_TESTS=1 but PostgreSQL initdb/pg_ctl binaries were not found');
  }
  test('PostgreSQL storage conformance skipped (PG binaries unavailable)', { skip: true }, () => {});
} else {
  let scratchDir;
  let pgDataDir;
  let pgSocketDir;
  let pgLogFile;
  let port;
  let databaseUrl;
  let pool;

  test.before(async () => {
    scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-pg-conformance-'));
    pgDataDir = path.join(scratchDir, 'pgdata');
    pgSocketDir = path.join(scratchDir, 'sock');
    pgLogFile = path.join(scratchDir, 'pg.log');
    fs.mkdirSync(pgSocketDir, { recursive: true });
    port = await getFreePort();
    execFileSync(initdbBin, ['-D', pgDataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
      stdio: 'pipe',
    });
    execFileSync(
      pgCtlBin,
      ['-D', pgDataDir, '-l', pgLogFile, '-w', '-o', `-p ${port} -k ${pgSocketDir} -h 127.0.0.1`, 'start'],
      { stdio: 'pipe' },
    );
    databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    pool = createPgStoragePool(databaseUrl, { max: 20 });
    await ensurePgSchema(pool);
  });

  test.after(async () => {
    if (pool) await pool.end().catch(() => {});
    if (pgDataDir && fs.existsSync(pgDataDir)) {
      try {
        execFileSync(pgCtlBin, ['-D', pgDataDir, '-m', 'immediate', 'stop'], { stdio: 'pipe' });
      } catch {
        // best-effort shutdown
      }
    }
    if (scratchDir) {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  });

  const conformanceCases = createStorageConformance({
    assertions: conformanceAssertions,
    withStorage: async (use) => {
      const sessionId = `durable:${crypto.randomUUID()}`;
      const storage = await openPgSessionStorage(pool, sessionId, { ensureSchema: false });
      try {
        await use(storage);
      } finally {
        await storage.close(CTX).catch(() => {});
      }
    },
  });

  for (const testCase of conformanceCases) {
    test(`pi-durable conformance (${conformanceCases.length}): ${testCase.name}`, async () => {
      await testCase.run();
    });
  }

  test('does not mutate global pg.types and keeps schema fixed at 8 tables', async () => {
    const globalInt8Parser = pg.types.getTypeParser(20, 'text');
    assert.strictEqual(typeof globalInt8Parser('9007199254740991'), 'string');

    const tablesRes = await pool.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name LIKE 'durable_%'
       ORDER BY table_name`,
    );
    assert.deepStrictEqual(
      tablesRes.rows.map((r) => r.table_name),
      [
        'durable_conversations',
        'durable_document_revisions',
        'durable_documents',
        'durable_entries',
        'durable_metadata',
        'durable_record_ids',
        'durable_submissions',
        'durable_tasks',
      ],
    );
  });

  test('isolates sessions in shared tables and supports atomic fork and delete', async () => {
    const sA = `durable:${crypto.randomUUID()}`;
    const sB = `durable:${crypto.randomUUID()}`;
    const storeA = await openPgSessionStorage(pool, sA);
    const storeB = await openPgSessionStorage(pool, sB);
    try {
      await storeA.commit([[{ type: 'conversation', value: { id: ROOT_CONVERSATION_ID } }]], () => {}, CTX);
      await storeB.commit([[{ type: 'conversation', value: { id: ROOT_CONVERSATION_ID } }]], () => {}, CTX);

      const eA = await storeA.mintId();
      const eB = await storeB.mintId();
      assert.strictEqual(eA, 2);
      assert.strictEqual(eB, 2);

      await storeA.commit(
        [[{ type: 'entry', value: { id: eA, conversationId: ROOT_CONVERSATION_ID, kind: 'note', data: { owner: 'A' } } }]],
        () => {},
        CTX,
      );
      await storeB.commit(
        [[{ type: 'entry', value: { id: eB, conversationId: ROOT_CONVERSATION_ID, kind: 'note', data: { owner: 'B' } } }]],
        () => {},
        CTX,
      );

      assert.deepStrictEqual((await storeA.entry(eA, CTX))?.entry.data, { owner: 'A' });
      assert.deepStrictEqual((await storeB.entry(eB, CTX))?.entry.data, { owner: 'B' });

      const forkedId = `durable:${crypto.randomUUID()}`;
      await pgForkSessionData(pool, {
        srcSessionId: sA,
        dstSessionId: forkedId,
        scopeKey: 'tenant-a::c1',
        canvasId: 'c1',
        durableVersion: '1.0.4',
      });
      const forkedStore = await openPgSessionStorage(pool, forkedId);
      assert.deepStrictEqual((await forkedStore.entry(eA, CTX))?.entry.data, { owner: 'A' });
      await forkedStore.close(CTX);

      const deleted = await pgDeleteSession(pool, null, sA);
      assert.strictEqual(deleted, true);
      // Forked session retains its own copy after parent deletion
      const reopenedFork = await openPgSessionStorage(pool, forkedId);
      assert.deepStrictEqual((await reopenedFork.entry(eA, CTX))?.entry.data, { owner: 'A' });
      await reopenedFork.close(CTX);
    } finally {
      await storeA.close(CTX).catch(() => {});
      await storeB.close(CTX).catch(() => {});
    }
  });

  test('50-concurrency write stress across distinct and shared sessions passes without corruption', async () => {
    const sessions = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const sid = `durable:${crypto.randomUUID()}`;
        const storage = await openPgSessionStorage(pool, sid, { ensureSchema: false });
        await storage.commit([[{ type: 'conversation', value: { id: ROOT_CONVERSATION_ID } }]], () => {}, CTX);
        return { sid, storage };
      }),
    );

    try {
      await Promise.all(
        sessions.map(async ({ sid, storage }, idx) => {
          const entryId = await storage.mintId();
          const seqs = [];
          const res = await storage.commit(
            [[{ type: 'entry', value: { id: entryId, conversationId: ROOT_CONVERSATION_ID, kind: 'stress', data: { idx, sid } } }]],
            (_i, seq) => seqs.push(seq),
            CTX,
          );
          assert.strictEqual(res.stored, 1);
          assert.strictEqual(seqs.length, 1);
          const got = await storage.entry(entryId, CTX);
          assert.deepStrictEqual(got?.entry.data, { idx, sid });
        }),
      );

      // Concurrent commits on a single shared session also serialize cleanly via FOR UPDATE
      const sharedSid = `durable:${crypto.randomUUID()}`;
      const shared = await openPgSessionStorage(pool, sharedSid, { ensureSchema: false });
      try {
        await shared.commit([[{ type: 'conversation', value: { id: ROOT_CONVERSATION_ID } }]], () => {}, CTX);
        const ids = [];
        for (let i = 0; i < 20; i += 1) ids.push(await shared.mintId());
        const results = await Promise.all(
          ids.map((id, i) =>
            shared.commit(
              [[{ type: 'entry', value: { id, conversationId: ROOT_CONVERSATION_ID, kind: 'shared-stress', data: { i } } }]],
              () => {},
              CTX,
            ),
          ),
        );
        assert.ok(results.every((r) => r.stored === 1));
        const scan = await shared.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, 50, undefined, CTX);
        assert.strictEqual(scan.items.length, 20);
      } finally {
        await shared.close(CTX);
      }
    } finally {
      await Promise.all(sessions.map(({ storage }) => storage.close(CTX).catch(() => {})));
    }
  });

  test('migrates legacy 1.6.0 JSON-quoted indexed strings idempotently without disturbing literal-quoted keys', async () => {
    const sid = `durable:${crypto.randomUUID()}`;
    await pool.query(
      'INSERT INTO durable_metadata (session_id, next_id, next_seq, scope_key) VALUES ($1, $2, $3, $4)',
      [sid, '20', 10, 'legacy-scope'],
    );
    await pool.query(
      'INSERT INTO durable_record_ids (session_id, id, record_type) VALUES ($1, 1, $2), ($1, 2, $3), ($1, 3, $4), ($1, 4, $5), ($1, 5, $5)',
      [sid, 'conversation', 'task', 'submission', 'document'],
    );
    await pool.query(
      'INSERT INTO durable_conversations (session_id, id, owner_conversation_id, owner_task_id, record) VALUES ($1, 1, NULL, NULL, $2)',
      [sid, JSON.stringify({ id: 1 })],
    );
    await pool.query(
      'INSERT INTO durable_tasks (session_id, id, conversation_id, kind, status, abort_requested, background, record) VALUES ($1, 2, 1, $2, $3, 0, 0, $4)',
      [sid, JSON.stringify('pi.tool'), 'terminal', JSON.stringify({ id: 2, conversationId: 1, kind: 'pi.tool', state: { status: 'terminal' }, abortRequested: false, background: false })],
    );
    await pool.query(
      'INSERT INTO durable_submissions (session_id, id, conversation_id, request_id, status, record) VALUES ($1, 3, 1, $2, $3, $4)',
      [sid, JSON.stringify('req-legacy-1'), 'done', JSON.stringify({ id: 3, conversationId: 1, requestId: 'req-legacy-1', status: 'done' })],
    );
    const liveRec = { id: 4, kind: 'pi.live', scope: { kind: 'conversation', conversationId: 1 }, history: 'latest', fork: 'initial', createdAt: 1 };
    await pool.query(
      'INSERT INTO durable_documents (session_id, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record) VALUES ($1, 4, $2, 0, $3, $4, 1, 1, NULL, $5)',
      [sid, JSON.stringify('pi.live'), JSON.stringify(''), 'conversation', JSON.stringify(liveRec)],
    );
    const quotedKeyRec = { id: 5, kind: 'beeftv.note', key: '"quoted"', scope: { kind: 'conversation', conversationId: 1 }, history: 'latest', fork: 'initial', createdAt: 2 };
    await pool.query(
      'INSERT INTO durable_documents (session_id, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record) VALUES ($1, 5, $2, 1, $3, $4, 1, 2, NULL, $5)',
      [sid, 'beeftv.note', '"quoted"', 'conversation', JSON.stringify(quotedKeyRec)],
    );

    const migPool1 = createPgStoragePool(databaseUrl, { max: 4 });
    const migPool2 = createPgStoragePool(databaseUrl, { max: 4 });
    try {
      await ensurePgSchema(migPool1);
      await ensurePgSchema(migPool2);

      const storage = await openPgSessionStorage(migPool2, sid, { ensureSchema: false });
      try {
        const tasks = await storage.scanTasks({ kind: 'pi.tool' }, 10, undefined, CTX);
        assert.strictEqual(tasks.items.length, 1);
        const sub = await storage.submissionByRequest(1, 'req-legacy-1', CTX);
        assert.strictEqual(sub?.id, 3);
        const live = await storage.findDocument({ kind: 'pi.live', scope: { kind: 'conversation', conversationId: 1 } }, 'current', CTX);
        assert.strictEqual(live?.id, 4);
        const quoted = await storage.findDocument({ kind: 'beeftv.note', key: '"quoted"', scope: { kind: 'conversation', conversationId: 1 } }, 'current', CTX);
        assert.strictEqual(quoted?.id, 5);
        // Duplicate active incarnation at migrated address must be refused
        const dupId = await storage.mintId();
        const dupRes = await storage.commit(
          [[{ type: 'document.create', record: { id: dupId, kind: 'pi.live', scope: { kind: 'conversation', conversationId: 1 }, history: 'latest', fork: 'initial' }, content: { kind: 'base', version: 1, value: {} } }]],
          () => {},
          CTX,
        );
        assert.strictEqual(dupRes.kind, 'refused');
        assert.strictEqual(dupRes.stored, 0);
      } finally {
        await storage.close(CTX);
      }
    } finally {
      await migPool1.end().catch(() => {});
      await migPool2.end().catch(() => {});
    }
  });
}
