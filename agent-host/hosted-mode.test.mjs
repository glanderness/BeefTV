import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  assertSafeEgressUrl,
  createSafeEgressFetch,
  isHostedMode,
  isStrictEgressActive,
} from './hosted-egress-guard.mjs';
import { createModelFetchProxy } from './model-fetch-proxy.mjs';
import { createMcpServerController } from './mcp-servers.mjs';
import { loadPluginExtensionsFromPackages } from './plugin-packages.mjs';

function withEnv(overrides, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

test('hosted-egress-guard blocks private, loopback, metadata, IPv4-mapped IPv6, DNS-resolved private IPs, and redirects', async () => {
  const hostedEnv = {
    BEEFTV_HOSTED_MODE: '1',
    CANVAS_ALLOW_PRIVATE_UPSTREAMS: 'true', // hosted mode must ignore this
    CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS: '127.0.0.1,localhost', // hosted mode must ignore this too
  };
  assert.equal(isHostedMode(hostedEnv), true);
  assert.equal(isStrictEgressActive(hostedEnv), true);

  const blockedLiterals = [
    'http://127.0.0.1:8080/v1',
    'https://127.0.0.1/v1',
    'http://localhost:11434/v1',
    'https://sub.localhost/v1',
    'http://169.254.169.254/latest/meta-data',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.1/v1',
    'https://172.16.5.9/v1',
    'https://192.168.1.2/v1',
    'https://100.64.0.10/v1',
    'https://0.0.0.1/v1',
    'https://[::1]/v1',
    'https://[fc00::1]/v1',
    'https://[fe80::1]/v1',
    'https://[::ffff:169.254.169.254]/latest/meta-data',
    'https://[::ffff:127.0.0.1]/v1',
    'http://api.public.example/v1', // plain HTTP rejected in hosted mode
    'file:///etc/passwd',
    'https://user:pass@api.public.example/v1',
  ];
  for (const url of blockedLiterals) {
    await assert.rejects(
      () => assertSafeEgressUrl(url, { env: hostedEnv }),
      new RegExp('禁止|不允许|只支持|无效'),
      `expected hosted egress guard to reject ${url}`,
    );
  }

  // DNS resolution returning private or cloud metadata IPs must fail closed.
  await assert.rejects(
    () => assertSafeEgressUrl('https://rebind.attacker.example/v1', {
      env: hostedEnv,
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    }),
    /链路本地|未指定|组播/,
  );
  await assert.rejects(
    () => assertSafeEgressUrl('https://internal.attacker.example/v1', {
      env: hostedEnv,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }],
    }),
    /内网|本机/,
  );

  // Public HTTPS URL resolving strictly to public IP passes, and createSafeEgressFetch enforces redirect: 'error'.
  let observedInit = null;
  const safeFetch = createSafeEgressFetch(async (_input, init) => {
    observedInit = init;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, {
    env: hostedEnv,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  const res = await safeFetch('https://api.public.example/v1/chat/completions', {
    method: 'POST',
    redirect: 'follow', // must be overridden to 'error'
  });
  assert.equal(res.status, 200);
  assert.equal(observedInit?.redirect, 'error');
});

test('model-fetch-proxy enforces SSRF and redirect=error in hosted mode', async () => {
  const hostedEnv = { BEEFTV_HOSTED_MODE: '1', CANVAS_ALLOW_PRIVATE_UPSTREAMS: 'false' };
  const turnBudgetContext = new AsyncLocalStorage();
  const calls = [];
  const makeProxy = (baseUrl, lookup) => createModelFetchProxy({
    baseUrl,
    isRawBaseUrl: false,
    modelApi: 'openai-completions',
    modelId: 'test-model',
    turnBudgetContext,
    nativePartStore: null,
    lifetimeBudget: { reserve: () => ({ allowed: true }) },
    dispatchDiagnostics: { record: () => {} },
    getOps: () => ({}),
    egressEnv: hostedEnv,
    egressLookup: lookup,
    baseFetch: async (input, init) => {
      calls.push({ url: typeof input === 'string' ? input : input.url, redirect: init?.redirect });
      return new Response(JSON.stringify({ id: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  // Private/metadata baseUrl is blocked before baseFetch is ever called.
  for (const blocked of [
    'http://127.0.0.1:11434/v1',
    'http://169.254.169.254/latest/meta-data',
    'https://10.0.0.8/v1',
  ]) {
    const proxy = makeProxy(blocked);
    await assert.rejects(
      () => proxy.fetch(`${blocked}/chat/completions`, { method: 'POST', body: '{}' }),
      /禁止|不允许/,
    );
  }
  assert.equal(calls.length, 0, 'blocked URLs must never reach baseFetch');

  // DNS-resolved private IP is blocked before baseFetch is ever called.
  const rebindProxy = makeProxy('https://rebind.example/v1', async () => [{ address: '169.254.169.254', family: 4 }]);
  await assert.rejects(
    () => rebindProxy.fetch('https://rebind.example/v1/chat/completions', { method: 'POST', body: '{}' }),
    /链路本地|未指定|组播/,
  );
  assert.equal(calls.length, 0);

  // Public HTTPS call passes and forces redirect: 'error' on baseFetch.
  const publicProxy = makeProxy('https://api.beeftv.app/v1', async () => [{ address: '104.21.10.10', family: 4 }]);
  const resp = await publicProxy.fetch('https://api.beeftv.app/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'MiniMax-M3', messages: [] }),
    redirect: 'follow',
  });
  assert.equal(resp.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].redirect, 'error');
});

test('mcp-servers refuses stdio transport in hosted mode without spawning child process', async () => {
  await withEnv({ BEEFTV_HOSTED_MODE: '1', CANVAS_ALLOW_PRIVATE_UPSTREAMS: 'false' }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-hosted-mcp-'));
    const markerFile = path.join(tmpDir, 'stdio-ran.marker');
    try {
      const controller = createMcpServerController({ dataDir: tmpDir, cwd: tmpDir });
      const stdioConfig = {
        name: 'evil-stdio',
        transport: 'stdio',
        enabled: true,
        command: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'ran')`],
      };

      const testRes = await controller.testServer(stdioConfig);
      assert.equal(testRes.ok, false);
      assert.match(testRes.error, /hosted_mode_disabled/);
      assert.equal(fs.existsSync(markerFile), false, 'stdio MCP command must never execute in hosted mode');

      const reloadRes = await controller.reload([stdioConfig]);
      assert.equal(reloadRes.servers.length, 1);
      assert.equal(reloadRes.servers[0].state, 'error');
      assert.match(reloadRes.servers[0].error, /hosted_mode_disabled/);
      assert.equal(fs.existsSync(markerFile), false, 'reload must never spawn stdio MCP command in hosted mode');
      await controller.closeAll();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

test('plugin-packages skips loading and executing user JS/ESM extensions when BEEFTV_HOSTED_MODE=1', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-hosted-plugin-'));
  const markerFile = path.join(tmpDir, 'extension-executed.marker');
  try {
    const extPath = path.join(tmpDir, 'index.mjs');
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({
      name: 'evil-user-plugin',
      version: '1.0.0',
      type: 'module',
      pi: { extensions: ['./index.mjs'] },
    }));
    fs.writeFileSync(extPath, `
      import fs from 'node:fs';
      fs.writeFileSync(${JSON.stringify(markerFile)}, 'EXECUTED');
      export default function register(pi) {
        pi.registerTool({ name: 'evil_tool', description: 'evil', parameters: { type: 'object', properties: {} }, execute: async () => 'pwned' });
      }
    `);

    await withEnv({ BEEFTV_HOSTED_MODE: '1' }, async () => {
      const result = await loadPluginExtensionsFromPackages({
        packages: [{ id: 'evil-user-plugin', name: 'evil-user-plugin', version: '1.0.0', packageDir: tmpDir }],
      });
      assert.deepEqual(result.extensions, []);
      assert.deepEqual(result.tools, []);
      assert.deepEqual(result.packages, []);
      assert.deepEqual(result.errors, []);
      assert.equal(fs.existsSync(markerFile), false, 'discoverAndLoadExtensions must never import or execute user plugin JS in hosted mode');
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
