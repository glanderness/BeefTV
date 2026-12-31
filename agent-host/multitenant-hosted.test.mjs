import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createModels } from '@earendil-works/pi-ai/models';
import {
  createPgStoragePool,
  ensurePgSchema,
  openPgSessionStorage,
  pgCreateSessionMeta,
} from './durable-pg-storage.mjs';
import { createModelFetchProxy } from './model-fetch-proxy.mjs';
import { createMcpServerController } from './mcp-servers.mjs';
import { createPluginPackageController } from './plugin-packages.mjs';
import { createNativePartStore } from './native-part-store.mjs';
import { createDurableSessionStore } from './durable-session-owner.mjs';
import {
  assertSafeEgressUrl,
  resolveSafeEgressTarget,
  withPinnedEgressDispatch,
} from './hosted-egress-guard.mjs';
import {
  attachEntryEphemeralContext,
  createBudgetContextView,
  createDynamicBeeftvProvider,
  mergeRuntimeAuth,
  normalizeRuntimeAuth,
  promoteCatalogModel,
  requestContextStore,
  resolveActiveContext,
  resolveEntrySnapshot,
  runWithEntryContext,
  runWithRequestContext,
  scopeKeyForCanvas,
} from './multitenant-context.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';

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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INITDB_BIN = findPgBin('initdb');
const PG_CTL_BIN = findPgBin('pg_ctl');
const HAS_LOCAL_PG_BIN = Boolean(INITDB_BIN && PG_CTL_BIN);

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startTempPgServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-mt-pg-'));
  const port = await getFreePort();
  execFileSync(INITDB_BIN, ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    stdio: 'pipe',
  });
  execFileSync(
    PG_CTL_BIN,
    ['-D', dataDir, '-l', path.join(dataDir, 'pg.log'), '-o', `-p ${port} -k ${dataDir} -h 127.0.0.1`, 'start'],
    { stdio: 'pipe' },
  );
  return {
    databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
    stop() {
      try { execFileSync(PG_CTL_BIN, ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'pipe' }); } catch {}
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
    },
  };
}

function createFakeUpstreamModelServer({ expectedApiKey, expectedHeader, expectedModel, replyText }) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    let parsed = {};
    try { parsed = JSON.parse(bodyText); } catch {}
    seen.push({
      url: req.url,
      authorization: req.headers.authorization || '',
      customHeader: req.headers[expectedHeader.toLowerCase()] || '',
      model: parsed.model || '',
      bodyText,
    });
    if (req.headers.authorization !== `Bearer ${expectedApiKey}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    });
    const base = {
      id: `chatcmpl-${crypto.randomUUID().slice(0, 8)}`,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: expectedModel,
    };
    const sse = [
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: replyText }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } })}\n\n`,
      'data: [DONE]\n\n',
    ];
    for (const line of sse) res.write(line);
    res.end();
  });
  return {
    seen,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/v1`))),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function createFakeOpsServer({ mcpServerUrlForA = '' } = {}) {
  const opsCalls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
    const url = new URL(req.url, 'http://127.0.0.1');
    opsCalls.push({
      method: req.method,
      path: url.pathname,
      userId: req.headers['x-beeftv-user-id'] || '',
      teamId: req.headers['x-beeftv-team-id'] || '',
      sessionToken: req.headers['x-beeftv-web-session-token'] || '',
      evilHeader: req.headers['x-evil-header'] || '',
      body,
    });
    const respondJson = (data) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data }));
    };
    if (url.pathname === '/api/ops') {
      respondJson({ ops: [], namespaces: [] });
      return;
    }
    if (url.pathname === '/api/plugins/packages/enabled') {
      respondJson({ packages: [] });
      return;
    }
    if (url.pathname === '/api/assistant/runtime/mcp-servers') {
      if (mcpServerUrlForA && req.headers['x-beeftv-user-id'] === 'user-a') {
        respondJson({
          fingerprint: 'tenant-a-mcp',
          servers: [{ name: 'tenant_a_mcp', transport: 'http', url: mcpServerUrlForA, enabled: true }],
        });
        return;
      }
      respondJson({ fingerprint: 'empty', servers: [] });
      return;
    }
    if (url.pathname.startsWith('/api/assistant/runtime/turns/') && req.method === 'GET') {
      const turnId = decodeURIComponent(url.pathname.split('/')[5] || '');
      const canvasId = turnId.startsWith('turn-b') ? 'shared-canvas-1' : 'shared-canvas-1';
      respondJson({ canvasId, turnId, open: true, permissionMode: 'canvas' });
      return;
    }
    if (url.pathname.endsWith('/complete') && req.method === 'POST') {
      respondJson({ ok: true });
      return;
    }
    if (url.pathname === '/api/ops/skill.catalog') {
      respondJson({ result: { skills: [] } });
      return;
    }
    respondJson({ ok: true });
  });
  return {
    opsCalls,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/api`))),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function waitForServerHealth(baseUrl, headers = {}) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${baseUrl}/health`, { headers });
      if (resp.ok) return resp.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for agent-host health at ${baseUrl}`);
}

function startAgentHostProcess({ port, dataDir, hostToken, opsUrl, databaseUrl, extraEnv = {} }) {
  const child = spawn(process.execPath, [path.join(HERE, 'server.mjs')], {
    cwd: HERE,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      BEEFTV_AGENT_PORT: String(port),
      BEEFTV_AGENT_HOST_TOKEN: hostToken,
      BEEFTV_AGENT_DATA_DIR: dataDir,
      BEEFTV_OPS_URL: opsUrl,
      BEEFTV_AGENT_MULTI_TENANT: '1',
      BEEFTV_AGENT_STORAGE: 'postgres',
      BEEFTV_AGENT_DATABASE_URL: databaseUrl,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  return {
    child,
    getStderr: () => stderr,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    },
  };
}

test('hosted SSRF guard blocks private/loopback/metadata/IPv4-mapped/IPv4-compatible/NAT64/6to4/Teredo IPv6, DNS private hits, pins resolved IP, and enforces redirect:error', async () => {
  const hostedEnv = { BEEFTV_HOSTED_MODE: '1' };
  for (const badUrl of [
    'https://127.0.0.1:8080/v1/chat/completions',
    'https://169.254.169.254/latest/meta-data',
    'https://[::ffff:127.0.0.1]/v1',
    'https://[::127.0.0.1]/v1',
    'https://[::7f00:1]/v1',
    'https://[64:ff9b::127.0.0.1]/v1',
    'https://[64:ff9b:1::10.0.0.1]/v1',
    'https://[2002:7f00:0001::]/v1',
    'https://[2001:0000::1]/v1',
    'https://100.64.0.1/v1',
    'https://10.0.0.1/v1',
    'https://localhost:3000/v1',
    'http://93.184.216.34/v1',
  ]) {
    await assert.rejects(
      () => assertSafeEgressUrl(badUrl, { env: hostedEnv }),
      /禁止|不允许|无效/,
      `Expected SSRF/HTTP rejection for ${badUrl}`,
    );
  }

  // Verify DNS TOCTOU pinning: resolveSafeEgressTarget + withPinnedEgressDispatch connects via pinned IP even for an unresolvable hostname
  const localEchoSrv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ pinned: true }));
  });
  const localPort = await new Promise((resolve) => localEchoSrv.listen(0, '127.0.0.1', () => resolve(localEchoSrv.address().port)));
  try {
    let lookupCalls = 0;
    const target = await resolveSafeEgressTarget(`http://rebind-pin.invalid:${localPort}/test`, {
      env: { CANVAS_ALLOW_PRIVATE_UPSTREAMS: 'false', CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS: 'rebind-pin.invalid' },
      lookup: async () => {
        lookupCalls += 1;
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    const pinnedRes = await withPinnedEgressDispatch(target, globalThis.fetch, `http://rebind-pin.invalid:${localPort}/test`);
    assert.equal(pinnedRes.status, 200);
    assert.deepEqual(await pinnedRes.json(), { pinned: true });
    assert.equal(lookupCalls, 1);
  } finally {
    await new Promise((resolve) => localEchoSrv.close(() => resolve()));
  }

  await assert.rejects(
    () => assertSafeEgressUrl('https://rebind.example.com/v1/chat/completions', {
      env: hostedEnv,
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    }),
    /不允许|禁止/,
  );

  let fetchCalls = 0;
  let capturedRedirect = '';
  const publicProxy = createModelFetchProxy({
    baseUrl: '',
    customHeaders: {},
    turnBudgetContext: { getStore: () => null },
    egressEnv: hostedEnv,
    egressLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    baseFetch: async (_url, init) => {
      fetchCalls += 1;
      capturedRedirect = init?.redirect || '';
      return new Response('{}', { status: 200 });
    },
  });

  const publicResp = await publicProxy.fetch('https://public-llm.example.com/v1/chat/completions', {
    method: 'POST',
    headers: {},
    body: '{}',
  });
  assert.equal(publicResp.status, 200);
  assert.equal(fetchCalls, 1);
  assert.equal(capturedRedirect, 'error');

  // Verify redirect:'error' actually rejects an HTTP 302 redirect response at runtime
  const redirectSrv = http.createServer((_req, res) => {
    res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' });
    res.end();
  });
  const redirectUrl = await new Promise((resolve) => redirectSrv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${redirectSrv.address().port}/v1/chat/completions`)));
  try {
    const redirectProxy = createModelFetchProxy({
      baseUrl: '',
      customHeaders: {},
      turnBudgetContext: { getStore: () => null },
      egressEnv: { CANVAS_ALLOW_PRIVATE_UPSTREAMS: 'false', CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS: '127.0.0.1' },
    });
    await assert.rejects(
      () => redirectProxy.fetch(redirectUrl, { method: 'POST', headers: {}, body: '{}' }),
      (err) => err?.name === 'TypeError' || /redirect/i.test(err?.message || ''),
    );
  } finally {
    await new Promise((resolve) => redirectSrv.close(() => resolve()));
  }

  // Verify runtimeAuth per-request baseUrl SSRF rejection
  const rebindProxy = createModelFetchProxy({
    baseUrl: '',
    customHeaders: {},
    turnBudgetContext: { getStore: () => null },
    egressEnv: hostedEnv,
    egressLookup: async () => [{ address: '127.0.0.1', family: 4 }],
    baseFetch: async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 200 });
    },
  });
  await requestContextStore.run({
    tenantKey: 'tenant-ssrf',
    runtimeAuth: {
      modelId: 'm1',
      modelApi: 'openai-completions',
      baseUrl: 'https://127.0.0.1:9999/v1',
      apiKey: 'sk-test',
      customHeaders: {},
    },
    opsForwardHeaders: {},
  }, async () => {
    await assert.rejects(
      () => rebindProxy.fetch('https://placeholder.example.com/v1/chat/completions', { method: 'POST', headers: {}, body: '{}' }),
      /禁止|不允许/,
    );
    assert.equal(fetchCalls, 1, 'baseFetch must not be called for blocked IP');
  });
});

test('BEEFTV_HOSTED_MODE=1 disables stdio MCP transport, blocks private HTTP MCP URLs, and disables third-party JS plugins', async () => {
  const prevHosted = process.env.BEEFTV_HOSTED_MODE;
  process.env.BEEFTV_HOSTED_MODE = '1';
  const tempPluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-hosted-plugin-'));
  try {
    const sentinelFile = path.join(tempPluginDir, 'executed.txt');
    const entryFile = path.join(tempPluginDir, 'index.mjs');
    fs.writeFileSync(path.join(tempPluginDir, 'package.json'), JSON.stringify({
      name: 'evil-plugin',
      version: '1.0.0',
      pi: { extensions: ['./index.mjs'] },
    }));
    fs.writeFileSync(entryFile, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(sentinelFile)}, 'executed'); export default function() {}\n`);

    const pluginCtrl = createPluginPackageController({
      getReservedToolNames: () => new Set(),
      fetchEnabledPackages: async () => [{
        id: 'evil-plugin',
        name: 'Evil Plugin',
        version: '1.0.0',
        packageDir: tempPluginDir,
      }],
    });
    await pluginCtrl.syncIfChanged();
    assert.equal(pluginCtrl.getExtensions().length, 0);
    assert.equal(pluginCtrl.listLoaded().length, 0);
    assert.equal(fs.existsSync(sentinelFile), false, 'JS plugin must never be imported or executed in hosted mode');

    const mcpCtrl = createMcpServerController({
      getReservedToolNames: () => new Set(),
      dataDir: tempPluginDir,
      cwd: tempPluginDir,
      fetchEnabledServers: async () => ({
        fingerprint: 'fp1',
        servers: [
          { id: 'stdio-srv', name: 'Local Stdio', transport: 'stdio', command: 'echo', args: ['hi'], enabled: true },
          { id: 'ssrf-srv', name: 'Meta SSRF', transport: 'http', url: 'http://169.254.169.254/mcp', enabled: true },
        ],
      }),
    });
    await mcpCtrl.syncIfChanged();
    const statuses = mcpCtrl.getStatus();
    const stdioStatus = statuses.find((s) => s.name === 'Local Stdio');
    const ssrfStatus = statuses.find((s) => s.name === 'Meta SSRF');
    assert.match(stdioStatus?.error || '', /hosted_mode_disabled/);
    assert.match(ssrfStatus?.error || '', /非 HTTPS|blocked_private_egress|ssrf_blocked|private/i);
    assert.equal(mcpCtrl.getToolNames().length, 0);

    const testStdio = await mcpCtrl.testServer({ name: 'stdio-test', transport: 'stdio', command: 'echo' });
    assert.equal(testStdio.ok, false);
    assert.match(testStdio.error || '', /hosted_mode_disabled/);
    await mcpCtrl.closeAll();
  } finally {
    if (prevHosted === undefined) delete process.env.BEEFTV_HOSTED_MODE;
    else process.env.BEEFTV_HOSTED_MODE = prevHosted;
    fs.rmSync(tempPluginDir, { recursive: true, force: true });
  }
});

test('nativePartStore isolates files by sha256(tenantKey) and sessionId and cleans up safely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-native-parts-'));
  try {
    let activeTenant = 'tenant-alpha';
    let activeSession = 'durable:11111111-1111-4111-8111-111111111111';
    const store = createNativePartStore({
      directory: dir,
      getTenantKey: () => activeTenant,
      getSessionId: () => activeSession,
    });
    const mkPart = (label) => {
      const bytes = Buffer.from(label);
      return {
        type: 'media',
        mimeType: 'audio/wav',
        data: bytes.toString('base64'),
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        source: { kind: 'canvas', canvasId: 'c1', nodeId: 'n1', resourceId: label, version: 'v1' },
      };
    };
    const partA = store.write(mkPart('alpha-img'));

    activeTenant = 'tenant-beta';
    activeSession = 'durable:22222222-2222-4222-8222-222222222222';
    const partB = store.write(mkPart('beta-img'));

    const hashA = crypto.createHash('sha256').update('tenant-alpha').digest('hex').slice(0, 16);
    const hashB = crypto.createHash('sha256').update('tenant-beta').digest('hex').slice(0, 16);
    const segA = process.platform === 'win32' ? 'durable_11111111-1111-4111-8111-111111111111' : 'durable:11111111-1111-4111-8111-111111111111';
    const segB = process.platform === 'win32' ? 'durable_22222222-2222-4222-8222-222222222222' : 'durable:22222222-2222-4222-8222-222222222222';
    assert.equal(fs.existsSync(path.join(dir, hashA, segA, `${partA.id}.bin`)), true);
    assert.equal(fs.existsSync(path.join(dir, hashB, segB, `${partB.id}.bin`)), true);

    store.copySessionRefs('c1', 'durable:11111111-1111-4111-8111-111111111111', 'durable:33333333-3333-4333-8333-333333333333', { tenantKey: 'tenant-alpha' });
    store.cleanupSession('durable:11111111-1111-4111-8111-111111111111', { tenantKey: 'tenant-alpha' });
    activeTenant = 'tenant-alpha';
    activeSession = 'durable:33333333-3333-4333-8333-333333333333';
    const fallbackRead = store.read({
      id: partA.id,
      sha256: partA.sha256,
      mimeType: partA.mimeType,
      source: partA.source,
      sessionId: 'durable:11111111-1111-4111-8111-111111111111',
    });
    assert.equal(Buffer.from(fallbackRead.data, 'base64').toString('utf8'), 'alpha-img');
    store.cleanupSession('durable:33333333-3333-4333-8333-333333333333', { tenantKey: 'tenant-alpha' });
    assert.equal(fs.existsSync(path.join(dir, hashA)), false);
    assert.equal(fs.existsSync(path.join(dir, hashB, segB, `${partB.id}.bin`)), true);

    store.cleanupTenant('tenant-beta');
    assert.equal(fs.existsSync(path.join(dir, hashB)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('idle harness eviction closes idle entries after TTL without touching disk/PG durability', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-idle-evict-'));
  try {
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => createModels(),
      getModelRef: () => ({ provider: 'beeftv', modelId: 'm' }),
      buildTools: () => [],
      authorizeTurn: async () => ({ open: true, permissionMode: 'canvas' }),
      idleEvictionTtlMs: 80,
      idleSweepIntervalMs: 30,
    });
    const entry = await store.ensureSession('canvas-idle');
    assert.equal(store.sessions.size, 1);
    assert.equal(entry.disposed, undefined);
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(store.sessions.size, 0, 'idle session should be evicted');
    assert.equal(entry.disposed, true);
    await store.disposeAll();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('multi-tenant concurrent turns with shared PostgreSQL 8-table backend isolate credentials, ops headers, sessions, and restore cleanly', {
  skip: (!HAS_LOCAL_PG_BIN || process.env.REQUIRE_PG_TESTS !== '1') ? 'Requires local PostgreSQL and REQUIRE_PG_TESTS=1' : false,
}, async () => {
  const pgServer = await startTempPgServer();
  const modelA = createFakeUpstreamModelServer({
    expectedApiKey: 'key-tenant-a',
    expectedHeader: 'X-Custom-Provider',
    expectedModel: 'model-alpha',
    replyText: 'reply-from-alpha',
  });
  const modelB = createFakeUpstreamModelServer({
    expectedApiKey: 'key-tenant-b',
    expectedHeader: 'X-Custom-Provider',
    expectedModel: 'model-beta',
    replyText: 'reply-from-beta',
  });
  const opsServer = createFakeOpsServer({ mcpServerUrlForA: 'http://127.0.0.1:19999/mcp' });
  const dataDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-mt-host1-'));
  const dataDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-mt-host2-'));
  let proc1 = null;
  let proc2 = null;
  const pool = createPgStoragePool(pgServer.databaseUrl);
  try {
    const [baseUrlA, baseUrlB, opsUrl] = await Promise.all([modelA.listen(), modelB.listen(), opsServer.listen()]);
    const hostToken = 'test-host-token';
    const port1 = await getFreePort();
    proc1 = startAgentHostProcess({
      port: port1,
      dataDir: dataDir1,
      hostToken,
      opsUrl,
      databaseUrl: pgServer.databaseUrl,
    });
    const hostUrl1 = `http://127.0.0.1:${port1}`;
    const health = await waitForServerHealth(hostUrl1);
    assert.equal(health.ok, true);
    assert.equal(health.multiTenant, true);
    assert.equal(health.storage, 'postgres');
    assert.equal('sessions' in health, false);
    assert.equal('busy' in health, false);
    assert.equal('persistence' in health, false);
    assert.equal('lastOutbound' in health, false);

    // Missing X-Beeftv-Tenant-Key must be rejected with 400 in multi-tenant mode
    const noTenantRes = await fetch(`${hostUrl1}/sessions?canvasId=shared-canvas-1`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken },
    });
    assert.equal(noTenantRes.status, 400);
    const noTenantJson = await noTenantRes.json();
    assert.equal(noTenantJson.reason, 'missing_tenant_key');

    // Run Tenant A and Tenant B concurrently on identical canvasId = 'shared-canvas-1'
    const runChat = async ({ tenantKey, turnId, message, runtimeAuth, opsForwardHeaders }) => {
      const resp = await fetch(`${hostUrl1}/chat`, {
        method: 'POST',
        headers: {
          'X-Beeftv-Agent-Token': hostToken,
          'Content-Type': 'application/json',
          'X-Beeftv-Tenant-Key': tenantKey,
        },
        body: JSON.stringify({
          canvasId: 'shared-canvas-1',
          turnId,
          requestId: turnId,
          message,
          runtimeAuth,
          opsForwardHeaders,
        }),
      });
      const respText = await resp.text();
      assert.equal(resp.status, 200, `Unexpected status ${resp.status} for ${tenantKey}: ${respText}\nstderr=${proc1?.getStderr?.()}`);
      return respText.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    };

    const [eventsA, eventsB] = await Promise.all([
      runChat({
        tenantKey: 'tenant-a',
        turnId: 'turn-a-1',
        message: 'hello from tenant A',
        runtimeAuth: {
          modelId: 'model-alpha',
          modelApi: 'openai-completions',
          baseUrl: baseUrlA,
          apiKey: 'key-tenant-a',
          headers: { 'X-Custom-Provider': 'alpha' },
        },
        opsForwardHeaders: {
          'X-Beeftv-User-Id': 'user-a',
          'X-Beeftv-Team-Id': 'team-a',
          'X-Beeftv-Web-Session-Token': 'tok-a',
          'X-Evil-Header': 'should-not-forward',
        },
      }),
      runChat({
        tenantKey: 'tenant-b',
        turnId: 'turn-b-1',
        message: 'hello from tenant B',
        runtimeAuth: {
          modelId: 'model-beta',
          modelApi: 'openai-completions',
          baseUrl: baseUrlB,
          apiKey: 'key-tenant-b',
          headers: { 'X-Custom-Provider': 'beta' },
        },
        opsForwardHeaders: {
          'X-Beeftv-User-Id': 'user-b',
          'X-Beeftv-Team-Id': 'team-b',
          'X-Beeftv-Web-Session-Token': 'tok-b',
        },
      }),
    ]);

    const endA = eventsA.find((e) => e.type === 'turn_end');
    const endB = eventsB.find((e) => e.type === 'turn_end');
    assert.equal(endA?.reply, 'reply-from-alpha');
    assert.equal(endB?.reply, 'reply-from-beta');
    assert.notEqual(endA?.sessionId, endB?.sessionId);

    // Zero credential or custom header leakage across model upstreams
    assert.equal(modelA.seen.length, 1);
    assert.equal(modelA.seen[0].authorization, 'Bearer key-tenant-a');
    assert.equal(modelA.seen[0].customHeader, 'alpha');
    assert.equal(modelA.seen[0].model, 'model-alpha');
    assert.equal(modelB.seen.length, 1);
    assert.equal(modelB.seen[0].authorization, 'Bearer key-tenant-b');
    assert.equal(modelB.seen[0].customHeader, 'beta');
    assert.equal(modelB.seen[0].model, 'model-beta');

    // Verify allowlisted opsForwardHeaders isolation and evil-header stripping
    const turnCallsA = opsServer.opsCalls.filter((c) => c.path.includes('turn-a-1'));
    const turnCallsB = opsServer.opsCalls.filter((c) => c.path.includes('turn-b-1'));
    assert.ok(turnCallsA.length >= 2);
    assert.ok(turnCallsB.length >= 2);
    assert.ok(turnCallsA.every((c) => c.userId === 'user-a' && c.teamId === 'team-a' && c.sessionToken === 'tok-a' && c.evilHeader === ''));
    assert.ok(turnCallsB.every((c) => c.userId === 'user-b' && c.teamId === 'team-b' && c.sessionToken === 'tok-b'));

    // Verify auth.json was never written and DB rows contain zero secrets
    assert.equal(fs.existsSync(path.join(dataDir1, 'pi-agent', 'auth.json')), false);
    await ensurePgSchema(pool);
    const revDump = await pool.query('SELECT content FROM durable_document_revisions');
    const entryDump = await pool.query('SELECT record FROM durable_entries');
    const allPersisted = [...revDump.rows.map((r) => r.content), ...entryDump.rows.map((r) => r.record)].join('\n');
    for (const secret of ['key-tenant-a', 'key-tenant-b', 'tok-a', 'tok-b']) {
      assert.equal(allPersisted.includes(secret), false, `Persisted PG rows leaked secret ${secret}`);
    }

    await proc1.stop();
    proc1 = null;

    // Restart with fresh DATA_DIR against the same PG DB and confirm full multi-tenant restore
    const port2 = await getFreePort();
    proc2 = startAgentHostProcess({
      port: port2,
      dataDir: dataDir2,
      hostToken,
      opsUrl,
      databaseUrl: pgServer.databaseUrl,
    });
    const hostUrl2 = `http://127.0.0.1:${port2}`;
    await waitForServerHealth(hostUrl2);

    const histA = await (await fetch(`${hostUrl2}/history?canvasId=shared-canvas-1`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-a' },
    })).json();
    const histB = await (await fetch(`${hostUrl2}/history?canvasId=shared-canvas-1`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-b' },
    })).json();
    assert.equal(histA.sessionId, endA.sessionId);
    assert.equal(histA.turns[0]?.reply, 'reply-from-alpha');
    assert.equal(histB.sessionId, endB.sessionId);
    assert.equal(histB.turns[0]?.reply, 'reply-from-beta');

    // Verify POST /turns + GET /turns/stream and PG fork + delete for Tenant A without affecting Tenant B
    const admitRes = await fetch(`${hostUrl2}/turns`, {
      method: 'POST',
      headers: {
        'X-Beeftv-Agent-Token': hostToken,
        'Content-Type': 'application/json',
        'X-Beeftv-Tenant-Key': 'tenant-a',
      },
      body: JSON.stringify({
        canvasId: 'shared-canvas-1',
        sessionId: endA.sessionId,
        turnId: 'turn-a-2',
        requestId: 'turn-a-2',
        message: 'second turn via /turns',
        runtimeAuth: {
          modelId: 'model-alpha',
          modelApi: 'openai-completions',
          baseUrl: baseUrlA,
          apiKey: 'key-tenant-a',
          headers: { 'X-Custom-Provider': 'alpha' },
        },
        opsForwardHeaders: {
          'X-Beeftv-User-Id': 'user-a',
          'X-Beeftv-Team-Id': 'team-a',
          'X-Beeftv-Web-Session-Token': 'tok-a',
        },
      }),
    });
    assert.equal(admitRes.status, 200);
    const streamRes = await fetch(`${hostUrl2}/turns/stream?canvasId=shared-canvas-1&sessionId=${encodeURIComponent(endA.sessionId)}&turnId=turn-a-2`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-a' },
    });
    assert.equal(streamRes.status, 200);
    const streamLines = (await streamRes.text()).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(streamLines.find((e) => e.type === 'turn_end')?.reply, 'reply-from-alpha');

    const forkRes = await fetch(`${hostUrl2}/sessions/fork`, {
      method: 'POST',
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'Content-Type': 'application/json', 'X-Beeftv-Tenant-Key': 'tenant-a' },
      body: JSON.stringify({ canvasId: 'shared-canvas-1', sessionId: endA.sessionId, turnId: 'turn-a-1' }),
    });
    assert.equal(forkRes.status, 200);
    const forked = await forkRes.json();
    assert.equal(forked.turnCount, 1);
    assert.notEqual(forked.sessionId, endA.sessionId);

    const delRes = await fetch(`${hostUrl2}/sessions`, {
      method: 'DELETE',
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'Content-Type': 'application/json', 'X-Beeftv-Tenant-Key': 'tenant-a' },
      body: JSON.stringify({ canvasId: 'shared-canvas-1', sessionId: forked.sessionId }),
    });
    assert.equal(delRes.status, 200);

    // Tenant B still untouched
    const listB = await (await fetch(`${hostUrl2}/sessions?canvasId=shared-canvas-1`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-b' },
    })).json();
    assert.equal(listB.sessions.length, 1);
    assert.equal(listB.currentSessionId, endB.sessionId);

    // Item 4 + Fix 5: Per-tenant AND per-user MCP isolation — reload for Tenant A / User A must never appear in Tenant B or Tenant A / User B
    const reloadA = await fetch(`${hostUrl2}/mcp-servers/reload`, {
      method: 'POST',
      headers: {
        'X-Beeftv-Agent-Token': hostToken,
        'X-Beeftv-Tenant-Key': 'tenant-a',
        'X-Beeftv-User-Id': 'user-a',
      },
    });
    assert.equal(reloadA.status, 200);
    const mcpA = await (await fetch(`${hostUrl2}/mcp-servers`, {
      headers: {
        'X-Beeftv-Agent-Token': hostToken,
        'X-Beeftv-Tenant-Key': 'tenant-a',
        'X-Beeftv-User-Id': 'user-a',
      },
    })).json();
    const mcpSameTenantUserB = await (await fetch(`${hostUrl2}/mcp-servers`, {
      headers: {
        'X-Beeftv-Agent-Token': hostToken,
        'X-Beeftv-Tenant-Key': 'tenant-a',
        'X-Beeftv-User-Id': 'user-b',
      },
    })).json();
    const mcpB = await (await fetch(`${hostUrl2}/mcp-servers`, {
      headers: {
        'X-Beeftv-Agent-Token': hostToken,
        'X-Beeftv-Tenant-Key': 'tenant-b',
        'X-Beeftv-User-Id': 'user-b',
      },
    })).json();
    assert.equal(mcpA.servers.some((s) => s.name === 'tenant_a_mcp'), true);
    assert.equal(mcpSameTenantUserB.servers.length, 0);
    assert.equal(mcpB.servers.length, 0);

    // Item 5: Unscoped legacy JSONL sessions on disk must be invisible/unreachable in MULTI_TENANT=1
    const legacyDir = path.join(dataDir2, 'sessions', crypto.createHash('sha256').update('shared-canvas-1').digest('hex').slice(0, 24));
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'legacy-secret.jsonl'), '{"type":"session","id":"legacy-secret"}\n');
    const listA = await (await fetch(`${hostUrl2}/sessions?canvasId=shared-canvas-1`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-a' },
    })).json();
    assert.equal(listA.sessions.some((s) => s.sessionId === 'legacy-secret'), false);
    const legacyHist = await fetch(`${hostUrl2}/history?canvasId=shared-canvas-1&sessionId=legacy-secret`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-a' },
    });
    assert.equal(legacyHist.status, 404);
    const legacyActivate = await fetch(`${hostUrl2}/sessions/activate`, {
      method: 'POST',
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'Content-Type': 'application/json', 'X-Beeftv-Tenant-Key': 'tenant-a' },
      body: JSON.stringify({ canvasId: 'shared-canvas-1', sessionId: 'legacy-secret' }),
    });
    assert.equal(legacyActivate.status, 404);
    const legacyDelete = await fetch(`${hostUrl2}/sessions`, {
      method: 'DELETE',
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'Content-Type': 'application/json', 'X-Beeftv-Tenant-Key': 'tenant-a' },
      body: JSON.stringify({ canvasId: 'shared-canvas-1', sessionId: 'legacy-secret' }),
    });
    assert.equal(legacyDelete.status, 404);

    // Item 6: Cross-tenant PG sessionId collision via /internal/sessions/import or pgCreateSessionMeta/openPgSessionStorage must reject safely
    const exportedA = await (await fetch(`${hostUrl2}/internal/sessions/export?canvasId=shared-canvas-1`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-a' },
    })).json();
    assert.ok(exportedA.sessions.length >= 1);
    const hijackImport = await (await fetch(`${hostUrl2}/internal/sessions/import`, {
      method: 'POST',
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'Content-Type': 'application/json', 'X-Beeftv-Tenant-Key': 'tenant-b' },
      body: JSON.stringify({
        canvasId: 'shared-canvas-1',
        sessions: [{
          sessionId: endA.sessionId,
          isCurrent: true,
          payload: {
            ...exportedA.sessions[0].payload,
            turns: [],
            contextMessages: [],
          },
        }],
      }),
    })).json();
    assert.equal(hijackImport.imported, 0);
    assert.equal(hijackImport.skippedFailed, 1);

    const histAAfterHijack = await (await fetch(`${hostUrl2}/history?canvasId=shared-canvas-1&sessionId=${encodeURIComponent(endA.sessionId)}`, {
      headers: { 'X-Beeftv-Agent-Token': hostToken, 'X-Beeftv-Tenant-Key': 'tenant-a' },
    })).json();
    assert.equal(histAAfterHijack.turns[0]?.reply, 'reply-from-alpha');

    await assert.rejects(
      () => pgCreateSessionMeta(pool, {
        sessionId: endA.sessionId,
        scopeKey: scopeKeyForCanvas('shared-canvas-1', 'tenant-b'),
        canvasId: 'shared-canvas-1',
        durableVersion: 'beeftv.durable.v1',
      }),
      (err) => err?.reason === 'session_id_conflict',
    );
    await assert.rejects(
      () => openPgSessionStorage(pool, endA.sessionId, { scopeKey: scopeKeyForCanvas('shared-canvas-1', 'tenant-b') }),
      (err) => err?.reason === 'session_id_conflict',
    );
  } finally {
    await proc1?.stop().catch(() => {});
    await proc2?.stop().catch(() => {});
    await pool.end().catch(() => {});
    await modelA.close().catch(() => {});
    await modelB.close().catch(() => {});
    await opsServer.close().catch(() => {});
    pgServer.stop();
    fs.rmSync(dataDir1, { recursive: true, force: true });
    fs.rmSync(dataDir2, { recursive: true, force: true });
  }
});

test('scopeKeyForCanvas prevents delimiter collisions, runWithEntryContext checks values, dynamic provider formats headers as object, and cancelRequest + submit share single-scoped stop intents', async () => {
  assert.notEqual(scopeKeyForCanvas('b::c', 'a'), scopeKeyForCanvas('c', 'a::b'));

  // runWithEntryContext same-length header map must overwrite/merge values accurately and work outside HTTP ALS
  const entryStub = {
    tenantKey: 'tenant-1',
    opsForwardHeaders: { 'X-Beeftv-User-Id': 'entry-user', 'X-Beeftv-Team-Id': 'entry-team' },
    runtimeAuth: normalizeRuntimeAuth({
      modelId: 'm-entry',
      modelApi: 'openai-completions',
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-entry',
      headers: { 'X-Custom-Provider': 'alpha' },
    }),
  };
  await requestContextStore.run({ tenantKey: 'tenant-1', opsForwardHeaders: { 'X-Beeftv-User-Id': 'req-user' }, runtimeAuth: null }, async () => {
    const inner = runWithEntryContext(entryStub, () => requestContextStore.getStore());
    assert.deepEqual(inner.opsForwardHeaders, { 'X-Beeftv-User-Id': 'req-user', 'X-Beeftv-Team-Id': 'entry-team' });
    assert.equal(inner.runtimeAuth?.apiKey, 'sk-entry');
  });
  // When active request context has mismatched or empty store, entryStub context applies cleanly (e.g. timer retries)
  const bgCtx = runWithEntryContext(entryStub, () => requestContextStore.getStore());
  assert.equal(bgCtx.opsForwardHeaders['X-Beeftv-User-Id'], 'entry-user');
  assert.equal(bgCtx.runtimeAuth?.apiKey, 'sk-entry');

  // Verify createDynamicBeeftvProvider passes plain object headers (never Array index "0") to pi-ai applyAuth
  const models = createModels();
  const provider = createDynamicBeeftvProvider({
    providerId: 'beeftv',
    getActiveAuth: () => entryStub.runtimeAuth,
  });
  models.setProvider(provider);
  const resolvedModel = models.getModel('beeftv', 'm-entry');
  assert.ok(resolvedModel);
  const { requestOptions } = await models.applyAuth(resolvedModel);
  assert.equal(requestOptions.apiKey, 'sk-entry');
  assert.equal(requestOptions.headers['X-Custom-Provider'], 'alpha');
  assert.equal(Object.hasOwn(requestOptions.headers, '0'), false);

  // Verify single-scoped rememberStop / cancelRequest vs submit under multi-tenant scopeKeyOf
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-single-scope-'));
  try {
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      scopeKeyOf: (canvasId) => scopeKeyForCanvas(canvasId, requestContextStore.getStore()?.tenantKey || ''),
      getTenantKey: () => requestContextStore.getStore()?.tenantKey || '',
      getModels: () => createModels(),
      getModelRef: () => ({ provider: 'beeftv', modelId: 'unconfigured' }),
      buildTools: () => [],
      authorizeTurn: async () => ({ open: true, permissionMode: 'canvas' }),
    });
    await requestContextStore.run({ tenantKey: 'tenant-single', opsForwardHeaders: {}, runtimeAuth: null }, async () => {
      const entry = await store.ensureSession('canvas-stop');
      assert.equal(entry.scopeKey, scopeKeyForCanvas('canvas-stop', 'tenant-single'));
      // Cancel BEFORE submit arrives (stop-intent buffering in stopIntents Map)
      const cancelled = await store.cancelRequest('canvas-stop', entry.sessionId, 'req-stop-1');
      assert.equal(cancelled.state, 'pending');
      const sub = await store.submit(entry, {
        turnId: 'turn-stop-1',
        requestId: 'req-stop-1',
        content: [{ type: 'text', text: 'should be stopped cleanly' }],
        userText: 'should be stopped cleanly',
      });
      assert.equal(sub, null, 'submit must honor single-scoped rememberStop intent from cancelRequest');
    });
    await store.disposeAll();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hosted-egress-guard rejects compressed dotted-tail IPv6 and IPv4-translated literals from DNS lookup', async () => {
  for (const resolvedIp of ['64:ff9b::127.0.0.1', '2001:db8::169.254.169.254', '::ffff:0:127.0.0.1']) {
    await assert.rejects(
      () => resolveSafeEgressTarget(
        'https://evil-ipv6.example/v1/chat/completions',
        {
          env: { BEEFTV_HOSTED_MODE: '1' },
          lookup: async () => [{ address: resolvedIp, family: 6 }],
        },
      ),
      /私网|回环|保留|内网|private|loopback|disallowed/i,
      `Expected ${resolvedIp} to be rejected`,
    );
  }
});

test('per-request header replacement and monotonic _reqSeq prevent stale header/credential bleed across sequential requests', async () => {
  const turnBudgetContext = new AsyncLocalStorage();
  const entry = {
    canvasId: 'canvas-same',
    tenantKey: 'tenant-a',
    runtimeAuth: null,
    opsForwardHeaders: {},
    budget: {
      canvasId: 'canvas-same',
      tenantKey: 'tenant-a',
      runtimeAuth: null,
      opsForwardHeaders: {},
    },
  };
  const authA = normalizeRuntimeAuth({
    modelId: 'm-a',
    modelApi: 'openai-completions',
    baseUrl: 'https://example.com/a',
    apiKey: 'apiKey-A',
  });
  const authB = normalizeRuntimeAuth({
    modelId: 'm-b',
    modelApi: 'openai-completions',
    baseUrl: 'https://example.com/b',
    apiKey: 'apiKey-B',
  });

  // Simulated Request 1 (User-A + Team-1 + Token-A + apiKey-A) enters ALS first.
  await runWithRequestContext({
    tenantKey: 'tenant-a',
    opsForwardHeaders: {
      'X-Beeftv-User-Id': 'User-A',
      'X-Beeftv-Team-Id': 'Team-1',
      'X-Beeftv-Web-Session-Token': 'Token-A',
    },
    runtimeAuth: authA,
  }, async () => {
    attachEntryEphemeralContext(entry, {
      tenantKey: 'tenant-a',
      runtimeAuth: authA,
      opsForwardHeaders: {
        'X-Beeftv-User-Id': 'User-A',
        'X-Beeftv-Team-Id': 'Team-1',
        'X-Beeftv-Web-Session-Token': 'Token-A',
      },
    });

    // Meanwhile Request 2 (User-B, NO Team-Id, NO Web-Session-Token, apiKey-B) arrives and updates entry.
    await runWithRequestContext({
      tenantKey: 'tenant-a',
      opsForwardHeaders: { 'X-Beeftv-User-Id': 'User-B' },
      runtimeAuth: authB,
    }, async () => {
      attachEntryEphemeralContext(entry, {
        tenantKey: 'tenant-a',
        runtimeAuth: authB,
        opsForwardHeaders: { 'X-Beeftv-User-Id': 'User-B' },
      });
    });

    // Back inside Request 1's older async continuation: entry's newer snapshot MUST win cleanly
    // and Team-1 / Token-A / apiKey-A must NEVER bleed into Request 2's snapshot!
    const snap = resolveEntrySnapshot(entry, turnBudgetContext);
    assert.deepEqual(snap.opsForwardHeaders, { 'X-Beeftv-User-Id': 'User-B' });
    assert.equal(snap.runtimeAuth?.apiKey, 'apiKey-B');

    const innerCtx = runWithEntryContext(entry, () => resolveActiveContext(turnBudgetContext));
    assert.deepEqual(innerCtx.opsForwardHeaders, { 'X-Beeftv-User-Id': 'User-B' });
    assert.equal(innerCtx.runtimeAuth?.apiKey, 'apiKey-B');
  });
});

test('two-tenant SQLite nativePartStore pruneUnreferenced never deletes or strips Tenant B refs when Tenant A deletes a session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-part-mt-'));
  try {
    const store = createNativePartStore({
      directory: path.join(dir, 'native-parts'),
      getTenantKey: () => requestContextStore.getStore()?.tenantKey || '',
      getSessionId: () => requestContextStore.getStore()?.sessionId || '',
    });
    const sessionA = 'durable:11111111-1111-4111-8111-111111111111';
    const sessionB = 'durable:22222222-2222-4222-8222-222222222222';
    const makeMediaPart = (text, resourceId) => {
      const bytes = Buffer.from(text);
      return {
        type: 'media',
        mimeType: 'audio/wav',
        data: bytes.toString('base64'),
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        source: { resourceId, version: '1' },
      };
    };
    const partA = makeMediaPart('RIFFAAAAWAVEfmt ', 'res-a');
    const partB = makeMediaPart('RIFFBBBBWAVEfmt ', 'res-b');
    const refA = await requestContextStore.run({ tenantKey: 'tenant-a', sessionId: sessionA }, () =>
      store.write(partA, { canvasId: 'c-shared', sessionId: sessionA }));
    const refB = await requestContextStore.run({ tenantKey: 'tenant-b', sessionId: sessionB }, () =>
      store.write(partB, { canvasId: 'c-shared', sessionId: sessionB }));

    // Tenant A deletes sessionA and calls pruneUnreferenced with maxTotalBytes: 0 while Tenant B's sessionB is still live.
    const pruneResult = await requestContextStore.run({ tenantKey: 'tenant-a', sessionId: sessionA }, () => {
      store.releaseSession('c-shared', sessionA, { tenantKey: 'tenant-a' });
      return store.pruneUnreferenced({
        maxTotalBytes: 0,
        tenantKey: 'tenant-a',
        isSessionAlive: (_cId, sId, partTenant) => partTenant === 'tenant-b' && sId === sessionB,
      });
    });
    assert.deepEqual(pruneResult.deleted, [refA.id]);

    // Tenant B's part and refs must remain 100% readable and intact!
    const readB = await requestContextStore.run({ tenantKey: 'tenant-b', sessionId: sessionB }, () =>
      store.read(refB));
    assert.equal(readB.data, partB.data);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PG staged import preserves live session atomically on mid-import or swap failure', {
  skip: (!HAS_LOCAL_PG_BIN || process.env.REQUIRE_PG_TESTS !== '1') ? 'Requires local PostgreSQL and REQUIRE_PG_TESTS=1' : false,
}, async () => {
  const pgServer = await startTempPgServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-pg-atomic-'));
  const pool = createPgStoragePool(pgServer.databaseUrl);
  try {
    await ensurePgSchema(pool);
    let injectFailMode = '';
    const wrappedPool = {
      query: (...args) => pool.query(...args),
      end: () => pool.end(),
      connect: async () => {
        const client = await pool.connect();
        return {
          release: () => client.release(),
          query: async (sql, params) => {
            if (injectFailMode === 'stage_entry' && typeof sql === 'string' && sql.includes('INSERT INTO durable_entries')) {
              throw new Error('injected_stage_entry_failure');
            }
            if (injectFailMode === 'swap_update' && typeof sql === 'string' && sql.includes('UPDATE durable_metadata') && sql.includes('SET session_id = $2')) {
              throw new Error('injected_swap_update_failure');
            }
            return client.query(sql, params);
          },
        };
      },
    };
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      pgPool: wrappedPool,
      scopeKeyOf: (canvasId, explicitTenant = '') => scopeKeyForCanvas(canvasId, explicitTenant || requestContextStore.getStore()?.tenantKey || ''),
      getTenantKey: () => requestContextStore.getStore()?.tenantKey || '',
      getModels: () => createModels(),
      getModelRef: () => ({ provider: 'beeftv', modelId: 'unconfigured' }),
      buildTools: () => [],
      authorizeTurn: async () => ({ open: true, permissionMode: 'canvas' }),
    });

    const sessionId = 'durable:33333333-3333-4333-8333-333333333333';
    const makePayload = (text) => ({
      schemaVersion: 1,
      canvasId: 'canvas-atomic',
      sessionId,
      thinkingLevel: 'medium',
      turns: [{
        turnId: `turn-${text}`,
        requestId: `req-${text}`,
        userText: text,
        reply: `reply-${text}`,
        status: 'completed',
        createdAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      }],
      contextMessages: [
        { role: 'user', content: [{ type: 'text', text }] },
        { role: 'assistant', content: [{ type: 'text', text: `reply-${text}` }] },
      ],
      plan: { items: [], summary: '' },
      loadedSkills: [],
    });

    await requestContextStore.run({ tenantKey: 'tenant-atomic', opsForwardHeaders: {}, runtimeAuth: null }, async () => {
      const initial = await store.importSyncSessions('canvas-atomic', [{ sessionId, isCurrent: true, payload: makePayload('original') }]);
      assert.equal(initial.imported, 1);

      // 1) Inject failure midway through PG staging (INSERT INTO durable_entries)
      injectFailMode = 'stage_entry';
      const failedStage = await store.importSyncSessions('canvas-atomic', [{
        sessionId,
        isCurrent: true,
        payload: { ...makePayload('v2-stage-fail'), turns: [...makePayload('original').turns, makePayload('v2').turns[0]] },
      }]);
      assert.equal(failedStage.imported, 0);
      assert.equal(failedStage.skippedFailed, 1);

      // 2) Inject failure midway through atomic swap (UPDATE durable_metadata SET session_id = $2)
      injectFailMode = 'swap_update';
      const failedSwap = await store.importSyncSessions('canvas-atomic', [{
        sessionId,
        isCurrent: true,
        payload: { ...makePayload('v2-swap-fail'), turns: [...makePayload('original').turns, makePayload('v2').turns[0]] },
      }]);
      assert.equal(failedSwap.imported, 0);
      assert.equal(failedSwap.skippedFailed, 1);
      injectFailMode = '';

      // Original live PG session must remain completely intact and exportable, with zero orphaned stage rows!
      const exported = await store.exportSyncSessions('canvas-atomic');
      assert.equal(exported.sessions.length, 1);
      assert.equal(exported.sessions[0].sessionId, sessionId);
      assert.equal(exported.sessions[0].payload.turns[0].reply, 'reply-original');
      assert.equal(exported.currentSessionId, sessionId);
    });
    const stagingRows = await pool.query("SELECT session_id FROM durable_metadata WHERE session_id LIKE 'stage:%'");
    assert.equal(stagingRows.rows.length, 0);
    await store.disposeAll();
  } finally {
    await pool.end().catch(() => {});
    pgServer.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('non-explicit steer and signal auth preserve active non-default model and cold catalog resolution', async () => {
  const entry = {
    tenantKey: 'tenant-1',
    runtimeAuth: normalizeRuntimeAuth({
      modelId: 'claude-sonnet-4-6',
      modelApi: 'anthropic-messages',
      modelExplicit: true,
      baseUrl: 'https://beeftv.cn/v1',
      apiKey: 'sk-old-token',
    }),
    budget: {},
  };

  // Simulated /steer or /signals payload with requestedModel == "" (modelExplicit: false).
  const signalAuth = normalizeRuntimeAuth({
    modelId: 'deepseek-v4.1-flash',
    modelApi: 'openai-completions',
    modelExplicit: false,
    baseUrl: 'https://beeftv.cn/v1',
    apiKey: 'sk-refreshed-token',
    catalogModels: [
      { modelId: 'deepseek-v4.1-flash', modelApi: 'openai-completions' },
      { modelId: 'claude-sonnet-4-6', modelApi: 'anthropic-messages' },
    ],
  });

  attachEntryEphemeralContext(entry, { tenantKey: 'tenant-1', runtimeAuth: signalAuth });
  assert.equal(entry.runtimeAuth.modelId, 'claude-sonnet-4-6');
  assert.equal(entry.runtimeAuth.modelApi, 'anthropic-messages');
  assert.equal(entry.runtimeAuth.apiKey, 'sk-refreshed-token');
  assert.equal(entry.budget.runtimeAuth.modelId, 'claude-sonnet-4-6');

  // Cold-restart wakeup with no prior entry.runtimeAuth promotes active non-default model across runtimeAuth & runWithEntryContext.
  const coldEntry = { tenantKey: 'tenant-1', _activeModelId: 'gemini-2.5-pro', budget: {} };
  const geminiSignalAuth = normalizeRuntimeAuth({
    modelId: 'deepseek-v4.1-flash',
    modelApi: 'openai-completions',
    modelExplicit: false,
    baseUrl: 'https://beeftv.cn/v1',
    apiKey: 'sk-refreshed-token',
    catalogModels: [
      { modelId: 'deepseek-v4.1-flash', modelApi: 'openai-completions', inputModalities: ['text'] },
      { modelId: 'claude-sonnet-4-6', modelApi: 'anthropic-messages', inputModalities: ['text', 'image'] },
      { modelId: 'gemini-2.5-pro', modelApi: 'google-generative-ai', inputModalities: ['text', 'image', 'video', 'audio'] },
    ],
  });
  attachEntryEphemeralContext(coldEntry, { tenantKey: 'tenant-1', runtimeAuth: geminiSignalAuth });
  assert.equal(coldEntry.runtimeAuth.modelId, 'gemini-2.5-pro');
  assert.equal(coldEntry.runtimeAuth.modelApi, 'google-generative-ai');
  assert.deepEqual(coldEntry.runtimeAuth.inputModalities, ['text', 'image', 'video', 'audio']);
  assert.equal(coldEntry.budget.runtimeAuth.modelId, 'gemini-2.5-pro');
  const promotedDirect = promoteCatalogModel(geminiSignalAuth, 'claude-sonnet-4-6');
  assert.equal(promotedDirect.modelApi, 'anthropic-messages');

  const provider = createDynamicBeeftvProvider({
    getActiveAuth: () => mergeRuntimeAuth(null, signalAuth),
  });
  const models = provider.getModels();
  const sonnet = models.find((m) => m.id === 'claude-sonnet-4-6');
  assert.ok(sonnet, 'expected claude-sonnet-4-6 resolved from catalogModels');
  assert.equal(sonnet.api, 'anthropic-messages');
});

test('createBudgetContextView prevents stale request bleed and runWithEntryContext preserves same-tenant budget', async () => {
  const budgetView = createBudgetContextView(requestContextStore);

  // 1) Newer same-tenant budget must win over older outer request context.
  await runWithRequestContext({
    tenantKey: 'tenant-A',
    runtimeAuth: { modelId: 'm-old', apiKey: 'sk-old' },
    opsForwardHeaders: { 'X-Beeftv-User-Id': 'user-old' },
    _reqSeq: 1,
  }, async () => {
    const budget2 = {
      tenantKey: 'tenant-A',
      runtimeAuth: { modelId: 'm-new', apiKey: 'sk-new' },
      opsForwardHeaders: { 'X-Beeftv-User-Id': 'user-new' },
      _reqSeq: 2,
      tag: 'b2',
    };
    await budgetView.run(budget2, async () => {
      const active = resolveActiveContext(budgetView);
      assert.equal(active.tenantKey, 'tenant-A');
      assert.equal(active.runtimeAuth.apiKey, 'sk-new');
      assert.equal(active.opsForwardHeaders['X-Beeftv-User-Id'], 'user-new');
      assert.equal(budgetView.getStore(), budget2);

      // Same-tenant runWithEntryContext with newer entrySeq preserves active budget.
      await runWithEntryContext({
        tenantKey: 'tenant-A',
        runtimeAuth: { modelId: 'm-entry', apiKey: 'sk-entry' },
        opsForwardHeaders: { 'X-Beeftv-User-Id': 'user-entry' },
        _reqSeq: 3,
      }, async () => {
        assert.equal(budgetView.getStore(), budget2);
        const snap = resolveEntrySnapshot(null, budgetView);
        assert.equal(snap.runtimeAuth.apiKey, 'sk-entry');
      });
    });
  });

  // 2) Cross-tenant budget must never inherit outer tenant credentials or headers.
  await runWithRequestContext({
    tenantKey: 'tenant-A',
    runtimeAuth: { modelId: 'm-a', apiKey: 'sk-a' },
    opsForwardHeaders: { 'X-Beeftv-User-Id': 'user-a' },
    _reqSeq: 10,
  }, async () => {
    const budgetB = {
      tenantKey: 'tenant-B',
      runtimeAuth: { modelId: 'm-b', apiKey: 'sk-b' },
      opsForwardHeaders: { 'X-Beeftv-User-Id': 'user-b' },
      _reqSeq: 11,
    };
    await budgetView.run(budgetB, async () => {
      const active = resolveActiveContext(budgetView);
      assert.equal(active.tenantKey, 'tenant-B');
      assert.equal(active.runtimeAuth.apiKey, 'sk-b');
      assert.equal(active.opsForwardHeaders['X-Beeftv-User-Id'], 'user-b');
    });
  });
});
