import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RUNTIME_AUTH_HEADER,
  extractRuntimeAuthHeader,
  runWithRequestContext,
} from './multitenant-context.mjs';
import { createTurnRouteHandlers } from './turn-routes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(HERE, 'server.mjs');

function makeMockRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      res.statusCode = status;
      res.headers = { ...headers };
      res.headersSent = true;
    },
    write(chunk) {
      res.body += String(chunk);
    },
    end(chunk) {
      if (chunk !== undefined) res.body += String(chunk);
      res.writableEnded = true;
    },
    once() {},
  };
  return res;
}

test('extractRuntimeAuthHeader decodes valid base64 JSON and rejects invalid or oversized values', () => {
  const payload = {
    modelId: 'gpt-5.4',
    modelApi: 'openai-completions',
    modelExplicit: true,
    baseUrl: 'https://api.beeftv.ai/v1',
    apiKey: 'sk-test-bluegreen',
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  const parsed = extractRuntimeAuthHeader({ headers: { [RUNTIME_AUTH_HEADER]: encoded } });
  assert.equal(parsed?.modelId, 'gpt-5.4');
  assert.equal(parsed?.apiKey, 'sk-test-bluegreen');
  assert.equal(parsed?.modelExplicit, true);

  assert.equal(extractRuntimeAuthHeader({ headers: { [RUNTIME_AUTH_HEADER]: 'not-valid-json' } }), null);
  assert.equal(extractRuntimeAuthHeader({ headers: { [RUNTIME_AUTH_HEADER]: 'a'.repeat(70 * 1024) } }), null);
  assert.equal(extractRuntimeAuthHeader({ headers: {} }), null);
});

test('handleHistoryRoute hydrates runtimeAuth before recoverForRead and preserves parked active turn on transient failure', async () => {
  let seenAuth = null;
  const sessionId = 'durable:11111111-1111-4111-8111-111111111111';
  const entry = {
    canvasId: 'c1',
    sessionId,
    persistence: 'ok',
    parkedTools: [{ durableTaskId: 11, name: 'generate_video' }],
  };
  const activeTurn = {
    turnId: 't-parked',
    requestId: 'req-parked',
    status: 'running',
    parked: true,
    parkedTools: [{ durableTaskId: 11, name: 'generate_video' }],
  };
  const handlers = createTurnRouteHandlers({
    durable: {
      async recoverForRead(e) {
        seenAuth = e.runtimeAuth;
        return {
          submission: null,
          unresumableReason: 'model_unavailable_for_resume',
          unresumableTurn: { turnId: 't-parked', requestId: 'req-parked', errorReason: 'turn_interrupted' },
        };
      },
      async inspectReadOnlyEntry() {
        throw new Error('unexpected read-only path');
      },
      async historyOf() {
        return { sessionId, turns: [], active: { ...activeTurn } };
      },
      async activateSession() {
        return entry;
      },
      async resolveCurrentSession() {
        return { sessionId, kind: 'durable', entry };
      },
    },
    ops: {},
    currentId: async () => sessionId,
    liveEntry: () => entry,
    followDurable: () => {},
    waitForDurableProjection: async () => {},
    ensureDescriptorsLoaded: async () => 0,
    syncExtensionsIfChanged: async () => [],
    getProviderReason: () => '',
    modelApi: 'openai-completions',
    modelId: 'gpt-5.4',
  });

  const reqAuth = {
    modelId: 'gpt-5.4',
    modelApi: 'openai-completions',
    modelExplicit: false,
    baseUrl: 'https://api.beeftv.ai/v1',
    apiKey: 'sk-cold-recover',
  };
  const res = makeMockRes();
  await runWithRequestContext({ tenantKey: 'tenant-1', runtimeAuth: reqAuth, opsForwardHeaders: { 'X-Beeftv-User-Id': 'u-1' } }, async () => {
    await handlers.handleHistoryRoute(new URL('http://127.0.0.1/history?canvasId=c1'), res);
  });

  assert.equal(seenAuth?.apiKey, 'sk-cold-recover');
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.pausedTurnReason, 'model_unavailable_for_resume');
  assert.equal(body.active?.turnId, 't-parked');
  assert.equal(body.active?.pausedTurnReason, 'model_unavailable_for_resume');
  assert.equal(body.turns.length, 0);
});

test('handleTurnStreamRoute returns 503 without emitting turn_end on transient unresumable reason', async () => {
  let seenAuth = null;
  const sessionId = 'durable:22222222-2222-4222-8222-222222222222';
  const entry = { canvasId: 'c1', sessionId, persistence: 'ok' };
  const handlers = createTurnRouteHandlers({
    durable: {
      hasSessionAsync: async () => true,
      async recoverForRead(e) {
        seenAuth = e.runtimeAuth;
        return {
          submission: null,
          unresumableReason: 'model_unavailable_for_resume',
          unresumableTurn: { turnId: 't1', requestId: 'req1', errorReason: 'turn_interrupted' },
        };
      },
      async historyOf() {
        return {
          sessionId,
          turns: [],
          active: { turnId: 't1', requestId: 'req1', status: 'running', parked: true },
        };
      },
      async activateSession() {
        return entry;
      },
    },
    ops: {},
    currentId: async () => sessionId,
    liveEntry: () => entry,
    followDurable: () => {},
    waitForDurableProjection: async () => {},
    ensureDescriptorsLoaded: async () => 0,
    syncExtensionsIfChanged: async () => [],
    getProviderReason: () => '',
    modelApi: 'openai-completions',
    modelId: 'gpt-5.4',
  });

  const res = makeMockRes();
  await runWithRequestContext({
    tenantKey: 'tenant-1',
    runtimeAuth: { modelId: 'gpt-5.4', modelApi: 'openai-completions', baseUrl: 'https://api.beeftv.ai/v1', apiKey: 'sk-stream' },
    opsForwardHeaders: { 'X-Beeftv-User-Id': 'u-1' },
  }, async () => {
    await handlers.handleTurnStreamRoute(new URL('http://127.0.0.1/turns/stream?canvasId=c1&turnId=t1&requestId=req1'), res);
  });

  assert.equal(seenAuth?.apiKey, 'sk-stream');
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.includes('turn_end'), false);
  assert.equal(JSON.parse(res.body).reason, 'model_unavailable_for_resume');
});

test('POST /drain requires host token and works in multi-tenant mode without tenant key', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-drain-test-'));
  const port = 39000 + Math.floor(Math.random() * 10000);
  const hostToken = 'drain-test-token-123';
  const nonce = 'drain-test-nonce-456';
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      BEEFTV_AGENT_PORT: String(port),
      BEEFTV_AGENT_HOST_TOKEN: hostToken,
      BEEFTV_AGENT_INSTANCE_NONCE: nonce,
      BEEFTV_AGENT_DATA_DIR: dataDir,
      BEEFTV_AGENT_MULTI_TENANT: '1',
      BEEFTV_OPS_URL: 'http://127.0.0.1:1/api',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 10000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`server exited early with ${child.exitCode}`);
      try {
        const health = await fetch(`${base}/health`, {
          headers: { 'X-Beeftv-Instance-Nonce': nonce },
          signal: AbortSignal.timeout(500),
        });
        if (health.ok) {
          ready = true;
          break;
        }
      } catch { /* retrying */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, 'agent-host failed to boot');

    const unauth = await fetch(`${base}/drain`, { method: 'POST' });
    assert.equal(unauth.status, 403);

    const ok = await fetch(`${base}/drain`, {
      method: 'POST',
      headers: {
        'X-Beeftv-Agent-Token': hostToken,
        'X-Beeftv-Instance-Nonce': nonce,
      },
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.draining, true);

    // Real-HTTP check: ~48 KiB JSON (~64 KiB base64) X-Beeftv-Runtime-Auth must NOT fail with HTTP 431.
    const bigPayload = JSON.stringify({
      modelId: 'gpt-5.4',
      modelApi: 'openai-completions',
      baseUrl: 'https://api.beeftv.ai/v1',
      apiKey: 'sk-big-header',
      catalogModels: Array.from({ length: 420 }, (_, i) => ({
        modelId: `model-${i}-long-catalog-entry`,
        modelApi: 'openai-completions',
      })),
    });
    const bigHeader = Buffer.from(bigPayload, 'utf8').toString('base64');
    assert.ok(bigHeader.length > 20 * 1024 && bigHeader.length <= 64 * 1024, `unexpected header len ${bigHeader.length}`);
    const bigRes = await fetch(`${base}/history?canvasId=nonexistent-canvas-431-check`, {
      headers: {
        'X-Beeftv-Agent-Token': hostToken,
        'X-Beeftv-Instance-Nonce': nonce,
        'X-Beeftv-Tenant-Key': 'tenant-431',
        'X-Beeftv-Runtime-Auth': bigHeader,
      },
    });
    assert.notEqual(bigRes.status, 431, 'server must accept large X-Beeftv-Runtime-Auth header without HTTP 431');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
