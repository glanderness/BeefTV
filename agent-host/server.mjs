// BeefTV 内置 pi 会话宿主（正式）：HTTP 适配器。
// 执行运行时只有 durable-session-owner.mjs 一套；旧 JSONL 会话只读历史在 session-owner.mjs。
// 画布操作桥在 operation-bridge.mjs。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { createModels, getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import { createDurableSessionStore, durableLifecycleState, durableStreamEvents, isCorruptSessionArtifactError, isDurableSessionId } from './durable-session-owner.mjs';
import { assertPiRuntimeCompatibility } from './pi-runtime-compat.mjs';
import { createDurableTurnProjection } from './durable-turn-projection.mjs';
import { handleSignalsRoute, updateParkedToolsState } from './durable-signals.mjs';
import { createDurableTurnBudget } from './durable-turn-budget.mjs';
import { normalizeReasoningEfforts, parseHostBaseUrlEnv, parseHostHeadersEnv, providerRegistration, providerUnavailableReason } from './canvas-turn.mjs';
import { createDurableRequestBudget } from './durable-request-budget.mjs';
import { createOperationBridge } from './operation-bridge.mjs';
import { createLegacyHistory } from './session-owner.mjs';
import { normalizeInputModalities } from './extensions/pi-creative-media/media-payload.mjs';
import { createNativePartStore } from './native-part-store.mjs';
import { createDispatchDiagnostics } from './dispatch-diagnostics.mjs';
import { createPluginPackageController } from './plugin-packages.mjs';
import { createMcpServerController } from './mcp-servers.mjs';
import { createModelFetchProxy, wrapProviderWithModelFetch } from './model-fetch-proxy.mjs';
import { closeSharedPhotonImages } from './shared-photon-images.mjs';
import { handleEventsRoute } from './events-route.mjs';
import { createTurnRouteHandlers } from './turn-routes.mjs';
import { createSessionRouteHandler } from './session-routes.mjs';
import { openHostTelemetry } from './durable-telemetry.mjs';
import { createPgStoragePool, ensurePgSchema } from './durable-pg-storage.mjs';
import { createTurnConcurrencyQueue, ensureTurnQueueSchema } from './turn-concurrency-queue.mjs';
import { isHostedMode } from './hosted-egress-guard.mjs';
import {
  attachEntryEphemeralContext,
  createDynamicBeeftvProvider,
  extractOpsForwardHeaders,
  extractTenantKey,
  getRequestContext,
  isMultiTenantEnabled,
  normalizeOpsForwardHeaders,
  resolveActiveContext,
  resolveEntrySnapshot,
  runWithEntryContext,
  runWithRequestContext,
  scopeKeyForCanvas,
  storageBackendMode,
} from './multitenant-context.mjs';
import {
  authorized as checkAuthorized,
  instanceOK as checkInstanceOK,
  instanceProof as computeInstanceProof,
  respond,
  respondStoreError as writeStoreError,
  sendLine,
} from './http-utils.mjs';

// SDK imports install npm undici's direct dispatcher. Restore Node's public env
// proxy support after imports, before any SDK/ops request or fetch wrapper runs.
if (process.env.NODE_USE_ENV_PROXY === '1' && typeof http.setGlobalProxyFromEnv === 'function') http.setGlobalProxyFromEnv();

const OPS_URL = (process.env.BEEFTV_OPS_URL || 'http://127.0.0.1:18090/api').replace(/\/+$/, '');
const OPS_PIPE = String(process.env.BEEFTV_OPS_PIPE || '').trim();
const HOST_TOKEN = process.env.BEEFTV_AGENT_HOST_TOKEN || '';
const DESKTOP_TOKEN = process.env.BEEFTV_AGENT_DESKTOP_TOKEN || '';
const ALLOWED_ORIGIN = process.env.BEEFTV_AGENT_ALLOWED_ORIGIN || '';
const DATA_DIR = process.env.BEEFTV_AGENT_DATA_DIR || '';
const LISTEN_FD = Number(process.env.BEEFTV_AGENT_LISTEN_FD || 0);
const LISTEN_PIPE = String(process.env.BEEFTV_AGENT_PIPE || '').trim();
const PORT_RAW = String(process.env.BEEFTV_AGENT_PORT || '').trim();
const INSTANCE_NONCE = process.env.BEEFTV_AGENT_INSTANCE_NONCE || '';
const LIFETIME_STDIN = process.env.BEEFTV_AGENT_LIFETIME_STDIN === '1';
if (!LISTEN_FD && !PORT_RAW && !LISTEN_PIPE) {
  console.error('agent-host: 缺少 BEEFTV_AGENT_PORT、BEEFTV_AGENT_LISTEN_FD 或 BEEFTV_AGENT_PIPE（由产品启动链注入）');
  process.exit(2);
}
const PORT = Number(PORT_RAW || 0);
const MODEL_ID = (process.env.BEEFTV_AGENT_MODEL || '').trim();
const MODEL_API = (process.env.BEEFTV_AGENT_API || 'openai-completions').trim();
const INPUT_MODALITIES = normalizeInputModalities(process.env.BEEFTV_AGENT_INPUT_MODALITIES || '');
const REASONING_EFFORTS = normalizeReasoningEfforts(process.env.BEEFTV_AGENT_REASONING_EFFORTS || '');
const { baseUrl: BASE_URL, isRaw: IS_RAW_BASE_URL } = parseHostBaseUrlEnv(process.env.BEEFTV_AGENT_BASE_URL || '');
const API_KEY = process.env.BEEFTV_AGENT_API_KEY || '';
const CUSTOM_HEADERS = parseHostHeadersEnv(process.env.BEEFTV_AGENT_HEADERS || '');
// 仅在渠道显式声明上限或环境变量注入时覆盖，未配置时交给内置目录模型默认值。
const MAX_OUTPUT_TOKENS = Number(process.env.BEEFTV_AGENT_MAX_TOKENS || 0);
const CONTEXT_WINDOW = Number(process.env.BEEFTV_AGENT_CONTEXT_WINDOW || 0);
const MAX_REQUESTS_PER_TURN = Number(process.env.BEEFTV_AGENT_MAX_REQUESTS_PER_TURN || 0);
const MAX_TOOL_STEPS_PER_TURN = Number(process.env.BEEFTV_AGENT_MAX_TOOL_STEPS_PER_TURN || 0);
const LIFETIME_REQUEST_BUDGET = Number(process.env.BEEFTV_AGENT_TOTAL_REQUEST_BUDGET || 0);
const READ_ONLY_MODE = process.env.BEEFTV_AGENT_READ_ONLY === '1';
const MULTI_TENANT = isMultiTenantEnabled(process.env);
const HOSTED_MODE = isHostedMode(process.env);
const STORAGE_MODE = storageBackendMode(process.env);
const DATABASE_URL = String(process.env.BEEFTV_AGENT_DATABASE_URL || '').trim();
const PG_POOL_MAX = Number(process.env.BEEFTV_AGENT_PG_POOL_MAX || 20);
const RAW_IDLE_TTL_MS = Number(process.env.BEEFTV_AGENT_IDLE_EVICTION_TTL_MS || 0);
const IDLE_EVICTION_TTL_MS = Number.isFinite(RAW_IDLE_TTL_MS) && RAW_IDLE_TTL_MS > 0
  ? Math.trunc(RAW_IDLE_TTL_MS)
  : ((MULTI_TENANT || STORAGE_MODE === 'postgres') ? 5 * 60 * 1000 : 0);
const IDLE_SWEEP_INTERVAL_MS = Number(process.env.BEEFTV_AGENT_IDLE_SWEEP_INTERVAL_MS || 0);
const RAW_PARKED_HEARTBEAT_MS = Number(process.env.BEEFTV_AGENT_PARKED_HEARTBEAT_MS || 0);
const PARKED_HEARTBEAT_MS = Number.isFinite(RAW_PARKED_HEARTBEAT_MS) && RAW_PARKED_HEARTBEAT_MS > 0
  ? Math.trunc(RAW_PARKED_HEARTBEAT_MS)
  : 15_000;
const envQueueInt = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : fallback;
};
// MAX_ACTIVE_GLOBAL / MAX_ACTIVE_PER_TENANT gate admission into active compute slots;
// parked turns wake without re-queuing and are strictly bounded by MAX_LIVE_GLOBAL / MAX_LIVE_PER_TENANT.
const MAX_ACTIVE_GLOBAL = envQueueInt('BEEFTV_AGENT_MAX_ACTIVE_GLOBAL', MULTI_TENANT ? 20 : 0);
const MAX_ACTIVE_PER_TENANT = envQueueInt('BEEFTV_AGENT_MAX_ACTIVE_PER_TENANT', MULTI_TENANT ? 3 : 0);
const MAX_QUEUED_GLOBAL = envQueueInt('BEEFTV_AGENT_MAX_QUEUED_GLOBAL', MULTI_TENANT ? 60 : 0);
const MAX_QUEUED_PER_TENANT = envQueueInt('BEEFTV_AGENT_MAX_QUEUED_PER_TENANT', MULTI_TENANT ? 3 : 0);
const MAX_LIVE_GLOBAL = envQueueInt('BEEFTV_AGENT_MAX_LIVE_GLOBAL', MULTI_TENANT ? 80 : 0);
const MAX_LIVE_PER_TENANT = envQueueInt('BEEFTV_AGENT_MAX_LIVE_PER_TENANT', MULTI_TENANT && MAX_ACTIVE_PER_TENANT > 0 ? MAX_ACTIVE_PER_TENANT * 2 : 0);
const QUEUE_MAX_WAIT_MS = envQueueInt('BEEFTV_AGENT_QUEUE_MAX_WAIT_MS', 180_000);
const QUEUE_ESTIMATED_TURN_SEC = envQueueInt('BEEFTV_AGENT_QUEUE_ESTIMATED_TURN_SEC', 15);
const QUEUE_ENABLED = MULTI_TENANT || MAX_ACTIVE_GLOBAL > 0 || MAX_ACTIVE_PER_TENANT > 0 || MAX_LIVE_GLOBAL > 0 || MAX_LIVE_PER_TENANT > 0;
const PROVIDER_ID = 'beeftv';

for (const [name, value] of Object.entries({ BEEFTV_AGENT_HOST_TOKEN: HOST_TOKEN,
  BEEFTV_AGENT_DATA_DIR: DATA_DIR })) {
  if (!value) { console.error(`agent-host: 缺少 ${name}（由产品启动链注入）`); process.exit(2); }
}
try {
  assertPiRuntimeCompatibility();
} catch (error) {
  console.error(`agent-host: ${error?.message || error}`);
  process.exit(2);
}
const SESSION_ROOT = path.join(DATA_DIR, 'sessions');
const RUN_ID = crypto.randomUUID();
const AGENT_DIR = path.join(DATA_DIR, 'pi-agent');
const WORKSPACE_ROOT = path.join(DATA_DIR, 'workspace');
fs.mkdirSync(SESSION_ROOT, { recursive: true });
fs.mkdirSync(AGENT_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

const pgPool = STORAGE_MODE === 'postgres' ? createPgStoragePool(DATABASE_URL, { max: PG_POOL_MAX }) : null;
if (pgPool) {
  await ensurePgSchema(pgPool);
  if (QUEUE_ENABLED) await ensureTurnQueueSchema(pgPool);
}
const turnQueue = createTurnConcurrencyQueue({
  pgPool,
  hostInstanceId: RUN_ID,
  enabled: QUEUE_ENABLED,
  maxActiveGlobal: MAX_ACTIVE_GLOBAL,
  maxActivePerTenant: MAX_ACTIVE_PER_TENANT,
  maxQueuedGlobal: MAX_QUEUED_GLOBAL,
  maxQueuedPerTenant: MAX_QUEUED_PER_TENANT,
  maxLiveGlobal: MAX_LIVE_GLOBAL,
  maxLivePerTenant: MAX_LIVE_PER_TENANT,
  maxWaitMs: QUEUE_MAX_WAIT_MS,
  estimatedTurnSec: QUEUE_ESTIMATED_TURN_SEC,
  onReapedQueued: (rows) => {
    const ids = rows.map((r) => `${r.hostInstanceId}:${r.turnId}`).join(', ');
    console.warn(`agent-host: reaped expired queued turn(s): ${ids}`);
  },
});

let providerReason = '';
let MODEL = null;
let modelRuntime = null;
let dynamicProvider = null;

function getProviderReason(overrideAuth = null) {
  if (!MULTI_TENANT) return providerReason;
  const auth = overrideAuth || resolveActiveContext(turnBudgetContext).runtimeAuth;
  if (!auth) return 'model_not_configured';
  return providerUnavailableReason({
    modelId: auth.modelId,
    baseUrl: auth.baseUrl,
    apiKey: auth.apiKey,
    api: auth.modelApi || 'openai-completions',
  });
}

async function initializeModel() {
  if (MULTI_TENANT) {
    providerReason = '';
    dynamicProvider = createDynamicBeeftvProvider({
      providerId: PROVIDER_ID,
      getActiveAuth: () => resolveActiveContext(turnBudgetContext).runtimeAuth,
    });
    return;
  }
  providerReason = providerUnavailableReason({ modelId: MODEL_ID, baseUrl: BASE_URL, apiKey: API_KEY, api: MODEL_API });
  if (providerReason) return;
  try {
    modelRuntime = await ModelRuntime.create({
      authPath: path.join(AGENT_DIR, 'auth.json'), modelsPath: null, refreshOnCreate: false,
    });
    modelRuntime.registerProvider(PROVIDER_ID, providerRegistration({
      api: MODEL_API, baseUrl: BASE_URL, modelId: MODEL_ID,
      maxTokens: MAX_OUTPUT_TOKENS, contextWindow: CONTEXT_WINDOW,
      inputModalities: INPUT_MODALITIES,
      reasoningEfforts: REASONING_EFFORTS,
    }));
    MODEL = modelRuntime.getModel(PROVIDER_ID, MODEL_ID);
    if (!MODEL) { providerReason = 'model_not_configured'; return; }
    providerReason = '';
  } catch (error) {
    providerReason = 'model_not_configured';
    console.error(`agent-host: 模型初始化失败 ${error?.message || error}`);
  }
}

const ledgerPath = path.join(DATA_DIR, 'agent-requests.jsonl');
const dispatchDiagnostics = createDispatchDiagnostics(ledgerPath, RUN_ID);

const lifetimeBudgetPath = path.join(DATA_DIR, 'agent-request-budget.json');
const lifetimeBudget = createDurableRequestBudget({ limit: LIFETIME_REQUEST_BUDGET, file: lifetimeBudgetPath });

const turnBudgetContext = new AsyncLocalStorage();
const nativePartStore = createNativePartStore({
  directory: path.join(DATA_DIR, 'native-parts'),
  getTenantKey: () => resolveActiveContext(turnBudgetContext).tenantKey,
  getSessionId: () => turnBudgetContext.getStore()?.sessionId || '',
});

const modelFetchProxy = createModelFetchProxy({
  baseUrl: BASE_URL,
  isRawBaseUrl: IS_RAW_BASE_URL,
  modelApi: MODEL_API,
  modelId: MODEL_ID,
  inputModalities: INPUT_MODALITIES,
  customHeaders: CUSTOM_HEADERS,
  turnBudgetContext,
  nativePartStore,
  lifetimeBudget,
  dispatchDiagnostics,
  getOps: () => ops,
});
const { outbound, getDispatched } = modelFetchProxy;

const ops = createOperationBridge({
  opsUrl: OPS_URL,
  opsPipe: OPS_PIPE,
  hostToken: HOST_TOKEN,
  desktopToken: DESKTOP_TOKEN,
  readOnly: READ_ONLY_MODE,
  turnBudgetContext,
  mediaModel: { api: MODEL_API, modelId: MODEL_ID, inputModalities: INPUT_MODALITIES },
  nativePartStore,
});

const legacy = createLegacyHistory({ sessionRoot: SESSION_ROOT, workspaceRoot: WORKSPACE_ROOT });
const effectiveLegacy = MULTI_TENANT ? null : legacy;

const getReservedToolNames = () => new Set([
  ...ops.descriptors.keys(),
  'plan_update',
  'skill_load',
  'canvas_timeline_deliver',
  'tool_search',
  'codemode',
  'read_mcp_resource',
]);

function createExtensionSync(label, controller, onChanged) {
  let inFlight = null;
  return {
    sync() {
      if (!inFlight) {
        inFlight = controller.syncIfChanged()
          .then(async (synced) => {
            if (synced.changed) {
              await onChanged().catch((error) => {
                console.error(`agent-host: ${label}扩展热重载失败（稍后可重试）：${error?.message || error}`);
              });
            }
            return synced;
          })
          .catch((error) => {
            console.error(`agent-host: ${label}同步失败（稍后可重试）：${error?.message || error}`);
            return { changed: false };
          })
          .finally(() => {
            inFlight = null;
          });
      }
      return inFlight;
    },
    waitIfInFlight: () => inFlight,
  };
}

const MAX_TENANT_EXTENSION_HOSTS = 256;

function extensionHostIdentityHeaders(opsForwardHeaders = null) {
  const raw = opsForwardHeaders || getRequestContext()?.opsForwardHeaders || {};
  const normalized = normalizeOpsForwardHeaders(raw);
  const out = {};
  if (normalized['X-Beeftv-Team-Id']) out['X-Beeftv-Team-Id'] = normalized['X-Beeftv-Team-Id'];
  if (normalized['X-Beeftv-User-Id']) out['X-Beeftv-User-Id'] = normalized['X-Beeftv-User-Id'];
  return out;
}

function extensionHostKey(tenantKey = '', opsForwardHeaders = null) {
  if (!MULTI_TENANT) return '';
  const cleanTenant = String(tenantKey || '').trim();
  const idHeaders = extensionHostIdentityHeaders(opsForwardHeaders);
  return JSON.stringify([cleanTenant, idHeaders['X-Beeftv-Team-Id'] || '', idHeaders['X-Beeftv-User-Id'] || '']);
}

function createExtensionHost(tenantKey = '', opsForwardHeaders = null) {
  const hostOpsHeaders = extensionHostIdentityHeaders(opsForwardHeaders);
  const hostKey = extensionHostKey(tenantKey, hostOpsHeaders);
  const withTenant = (fn) => {
    const reqCtx = getRequestContext();
    if (!tenantKey) return fn();
    if (reqCtx && reqCtx.tenantKey === tenantKey && extensionHostKey(tenantKey, reqCtx.opsForwardHeaders) === hostKey) {
      return fn();
    }
    return runWithRequestContext({ tenantKey, opsForwardHeaders: hostOpsHeaders, runtimeAuth: null }, fn);
  };
  const tenantDataDir = tenantKey
    ? path.join(DATA_DIR, 'tenants', crypto.createHash('sha256').update(hostKey).digest('hex').slice(0, 16))
    : DATA_DIR;
  const pluginController = createPluginPackageController({
    getReservedToolNames,
    fetchEnabledPackages: () => withTenant(async () => {
      const data = await ops.opsRequest('GET', '/plugins/packages/enabled');
      return Array.isArray(data?.packages) ? data.packages : Array.isArray(data) ? data : [];
    }),
    reportLoadError: (pluginId, error) => withTenant(async () => {
      await ops.opsRequest('POST', `/plugins/${encodeURIComponent(pluginId)}/load-error`, {
        error: String(error?.message || error),
      });
    }),
  });
  const mcpController = createMcpServerController({
    getReservedToolNames,
    dataDir: tenantDataDir,
    cwd: WORKSPACE_ROOT,
    fetchEnabledServers: () => withTenant(async () => {
      const data = await ops.opsRequest('GET', '/assistant/runtime/mcp-servers');
      return data && typeof data === 'object' ? data : { fingerprint: '', servers: [] };
    }),
  });
  const combinedExtensions = () => [...pluginController.getExtensions(), ...mcpController.getExtensions()];
  let reloadQueue = Promise.resolve();
  const queueExtensionReload = () => {
    const next = reloadQueue.catch(() => {}).then(() =>
      durable.reloadPluginExtensions(
        combinedExtensions(),
        MULTI_TENANT
          ? (entry) => extensionHostKey(entry?.tenantKey || '', entry?.opsForwardHeaders) === hostKey
          : '',
      ),
    );
    reloadQueue = next;
    return next;
  };
  const pluginSync = createExtensionSync('插件', pluginController, queueExtensionReload);
  const mcpSync = createExtensionSync('MCP ', mcpController, queueExtensionReload);
  return {
    pluginController,
    mcpController,
    pluginSync,
    mcpSync,
    combinedExtensions,
    queueExtensionReload,
  };
}

const defaultExtensionHost = createExtensionHost('');
const tenantExtensionHosts = new Map();
function getExtensionHost(tenantKey = '', opsForwardHeaders = getRequestContext()?.opsForwardHeaders || null) {
  if (!MULTI_TENANT) return defaultExtensionHost;
  const cleanTenant = String(tenantKey || '').trim();
  const key = extensionHostKey(cleanTenant, opsForwardHeaders);
  let host = tenantExtensionHosts.get(key);
  if (host) {
    // Refresh insertion order for LRU eviction.
    tenantExtensionHosts.delete(key);
    tenantExtensionHosts.set(key, host);
    return host;
  }
  host = createExtensionHost(cleanTenant, opsForwardHeaders);
  tenantExtensionHosts.set(key, host);
  while (tenantExtensionHosts.size > MAX_TENANT_EXTENSION_HOSTS) {
    const oldestKey = tenantExtensionHosts.keys().next().value;
    const evicted = tenantExtensionHosts.get(oldestKey);
    tenantExtensionHosts.delete(oldestKey);
    void evicted?.mcpController?.closeAll?.().catch(() => {});
  }
  return host;
}
function syncExtensionsIfChanged(
  tenantKey = getRequestContext()?.tenantKey || '',
  opsForwardHeaders = getRequestContext()?.opsForwardHeaders || null,
) {
  if (MULTI_TENANT && !String(tenantKey || '').trim()) {
    return Promise.resolve([]);
  }
  const host = getExtensionHost(tenantKey, opsForwardHeaders);
  return Promise.all([host.pluginSync.sync(), host.mcpSync.sync()]);
}

let hostToolsRefreshPromise = null;
function refreshMountedHostTools() {
  if (!hostToolsRefreshPromise) {
    hostToolsRefreshPromise = durable.refreshHostTools()
      .catch((error) => {
        console.error(`agent-host: 会话画布工具刷新失败（稍后可重试）：${error?.message || error}`);
      })
      .finally(() => {
        hostToolsRefreshPromise = null;
      });
  }
  return hostToolsRefreshPromise;
}

async function ensureDescriptorsLoaded() {
  const count = await ops.ensureDescriptorsLoaded();
  if (count > 0 && durable.sessions.size > 0) {
    await refreshMountedHostTools();
  }
  return count;
}

const hostTelemetry = await openHostTelemetry(DATA_DIR);

function findSessionEntry(sessionId) {
  if (!sessionId) return null;
  for (const entry of durable.sessions.values()) {
    if (entry?.sessionId === sessionId) return entry;
  }
  return null;
}

function runWithSessionFallback(sessionId, fn) {
  if (getRequestContext()) return fn();
  const entry = findSessionEntry(sessionId);
  return entry ? runWithEntryContext(entry, fn) : fn();
}

const durable = createDurableSessionStore({
  sessionRoot: SESSION_ROOT, workspaceRoot: WORKSPACE_ROOT, buildTools: ops.buildTools, getNamespaces: ops.getNamespaces,
  pgPool,
  scopeKeyOf: (canvasId, explicitTenantKey = '') => (MULTI_TENANT
    ? scopeKeyForCanvas(canvasId, explicitTenantKey || getRequestContext()?.tenantKey || '')
    : String(canvasId || '')),
  getTenantKey: () => resolveActiveContext(turnBudgetContext).tenantKey,
  idleEvictionTtlMs: IDLE_EVICTION_TTL_MS,
  idleSweepIntervalMs: IDLE_SWEEP_INTERVAL_MS,
  opsRequest: ops.opsRequest,
  nativePartStore,
  personalizationDataDir: DATA_DIR,
  legacy: effectiveLegacy,
  telemetry: hostTelemetry.telemetry,
  dispatchDiagnostics,
  extensions: (entry) => getExtensionHost(entry?.tenantKey || '', entry?.opsForwardHeaders || {}).combinedExtensions(),
  getModels: entry => {
    const models = createModels();
    const getEntryAuth = () => resolveEntrySnapshot(entry, turnBudgetContext).runtimeAuth || null;
    const provider = MULTI_TENANT
      ? createDynamicBeeftvProvider({ providerId: PROVIDER_ID, getActiveAuth: getEntryAuth })
      : modelRuntime?.getProvider(PROVIDER_ID);
    if (!provider) return models;
    const runInEntryBudget = (fn) => runWithEntryContext(entry, () => {
      const snap = resolveEntrySnapshot(entry, turnBudgetContext);
      if ((entry.compacting || entry.compactingHookCount > 0) && !entry.busy) {
        const compactBudget = {
          sessionId: entry.sessionId,
          canvasId: entry.canvasId,
          tenantKey: snap.tenantKey,
          runtimeAuth: snap.runtimeAuth,
          opsForwardHeaders: snap.opsForwardHeaders,
          _reqSeq: snap._reqSeq,
          requestId: 'compact',
          maxRequests: 0,
          requests: 0,
          generation: { durable: true, aborted: false },
        };
        return turnBudgetContext.run(compactBudget, fn);
      }
      if (!entry.budget) entry.budget = createDurableTurnBudget(entry, { maxRequests: MAX_REQUESTS_PER_TURN, maxToolSteps: MAX_TOOL_STEPS_PER_TURN });
      entry.budget.sessionId = entry.sessionId;
      entry.budget.nativeHistory = entry.nativeHistory;
      entry.budget.generation = entry.generation;
      entry.budget.turnId = entry.turn.turnId;
      entry.budget.canvasId = entry.canvasId;
      entry.budget.requestId = entry.input?.requestId;
      attachEntryEphemeralContext(entry, {
        tenantKey: snap.tenantKey,
        runtimeAuth: snap.runtimeAuth,
        opsForwardHeaders: snap.opsForwardHeaders,
        reqSeq: snap._reqSeq,
      });
      return turnBudgetContext.run(entry.budget, fn);
    });
    models.setProvider(wrapProviderWithModelFetch(provider, modelFetchProxy.fetch, runInEntryBudget));
    return models;
  },
  getModelRef: (entry) => {
    const auth = resolveEntrySnapshot(entry, turnBudgetContext).runtimeAuth || null;
    if (MULTI_TENANT) return { provider: PROVIDER_ID, modelId: auth?.modelId || null };
    return { provider: PROVIDER_ID, modelId: auth?.modelId || MODEL_ID };
  },
  authorizeContinuation: ({ id, turnId, sessionId }) => runWithSessionFallback(sessionId, () =>
    ops.opsRequest('POST', `/assistant/runtime/continuations/${encodeURIComponent(id)}/verify`, { turnId, sessionId })),
  skills: {
    readContext: async (entry, turnId) => runWithEntryContext(entry, () =>
      ops.opsRequest('GET', `/assistant/runtime/canvases/${encodeURIComponent(entry.canvasId)}/skill-context?sessionId=${encodeURIComponent(entry.sessionId)}${turnId ? `&turnId=${encodeURIComponent(turnId)}` : ''}`)),
    changeContext: async (entry, change, turnId) => runWithEntryContext(entry, () =>
      ops.opsRequest('POST', `/assistant/runtime/canvases/${encodeURIComponent(entry.canvasId)}/skill-context`, { ...change, sessionId: entry.sessionId, ...(turnId ? { turnId } : {}) })),
    readVersion: async (entry, pin, signal, turnId) => runWithEntryContext(entry, async () =>
      (await ops.opsRequest('POST', '/ops/skill.get', { params: pin }, signal, turnId || entry.turn.turnId)).result),
    readCatalog: async (entry, signal, turnId, query = {}) => runWithEntryContext(entry, async () =>
      (await ops.opsRequest('POST', '/ops/skill.catalog', { params: query }, signal, turnId || entry.turn.turnId)).result),
  },
  readCanvas: async (entry, signal, turnId) => runWithEntryContext(entry, async () => {
    if (ops.descriptors.size === 0) await ensureDescriptorsLoaded().catch(() => {});
    if (!ops.descriptors.has('canvas_get')) return null;
    const { result } = await ops.opsRequest('POST', '/ops/canvas.get', { params: { canvasId: entry.canvasId } }, signal, turnId || entry.turn.turnId);
    const canvas = result?.canvas;
    // Read the full Go document, not the operation wrapper or the paged model view.
    // Stored empty documents may omit/null collections; other shapes are unknown.
    if (result?.canvasId !== entry.canvasId || !canvas || typeof canvas !== 'object' || Array.isArray(canvas) ||
        !Number.isSafeInteger(canvas.revision) || canvas.revision < 0 ||
        (canvas.nodes != null && !Array.isArray(canvas.nodes)) ||
        (canvas.connections != null && !Array.isArray(canvas.connections))) throw new Error('invalid_canvas_read_result');
    return {
      ...canvas,
      nodes: canvas.nodes ?? [],
      connections: canvas.connections ?? [],
      ...(typeof result?.creativeBibleDigest === 'string' && result.creativeBibleDigest.trim()
        ? { creativeBibleDigest: result.creativeBibleDigest.trim() }
        : {}),
      ...(typeof result?.activeMandateDigest === 'string' && result.activeMandateDigest.trim()
        ? { activeMandateDigest: result.activeMandateDigest.trim() }
        : {}),
    };
  }),
  authorizeTurn: async ({ canvasId, turnId, sessionId }) => runWithSessionFallback(sessionId, async () => {
    const state = await ops.opsRequest('GET', `/assistant/runtime/turns/${encodeURIComponent(turnId)}`);
    if (sessionId && state.open && state.durableSessionId !== sessionId) {
      await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(turnId)}/bind-session`, { sessionId });
    }
    if (state.canvasId !== canvasId) throw Object.assign(new Error('turn_not_open'), { reason: 'turn_not_open', details: state });
    return state;
  }),
  openTurn: ({ turnId, canvasId, permissionMode, sessionId }) => runWithSessionFallback(sessionId, () =>
    ops.opsRequest('POST', '/assistant/runtime/turns', {
      turnId,
      canvasId,
      permissionMode,
      sessionId,
    })),
  onFollowUpStarted: (entry, submission) => {
    if (entry.running && entry.runningSubmissionId !== submission.id) {
      void entry.running.catch(() => {}).then(() => followDurable(entry, submission));
    } else {
      followDurable(entry, submission);
    }
  },
  completeTurn: ({ turnId, sessionId }) => runWithSessionFallback(sessionId, () =>
    ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(turnId)}/complete`, {})),
  runWithBudget: (entry, fn) => runWithEntryContext(entry, () => {
    const snap = resolveEntrySnapshot(entry, turnBudgetContext);
    if (!entry.budget) entry.budget = createDurableTurnBudget(entry, { maxRequests: MAX_REQUESTS_PER_TURN, maxToolSteps: MAX_TOOL_STEPS_PER_TURN });
    entry.budget.sessionId = entry.sessionId;
    entry.budget.nativeHistory = entry.nativeHistory;
    entry.budget.generation = entry.generation;
    entry.budget.turnId = entry.turn.turnId;
    entry.budget.canvasId = entry.canvasId;
    entry.budget.requestId = entry.input?.requestId;
    attachEntryEphemeralContext(entry, {
      tenantKey: snap.tenantKey,
      runtimeAuth: snap.runtimeAuth,
      opsForwardHeaders: snap.opsForwardHeaders,
      reqSeq: snap._reqSeq,
    });
    return turnBudgetContext.run(entry.budget, fn);
  }),
});

function currentId(canvasId) {
  return durable.readSafeCurrentPointerAsync(canvasId);
}
function liveEntry(canvasId) {
  return durable.liveEntry(canvasId);
}
async function isLiveEntryBusy(canvasId) {
  const tenantKey = getRequestContext()?.tenantKey || '';
  if (turnQueue.findQueuedForCanvas(canvasId, '', tenantKey)) return true;
  return (await durable.busyState(canvasId)).busy;
}
// A conversation of this canvas: a durable session created for it, or one of its legacy sessions.
async function ownsSession(canvasId, sessionId) {
  if (isDurableSessionId(sessionId)) return durable.hasSessionAsync(canvasId, sessionId);
  if (MULTI_TENANT) return false;
  try { return sessionId === (await currentId(canvasId)) || Boolean(SessionManager.findById(legacy.canvasWorkspace(canvasId), sessionId, legacy.canvasSessionDir(canvasId))); }
  catch { return false; }
}
function emitDurable(entry, event) {
  // History reads restore this progress. It lives in memory only; the official task persists itself.
  updateParkedToolsState(entry, event);
  if (entry.queueSlotKey && ['snapshot', 'tool_parked', 'tool_unparked', 'tool_execution_end'].includes(event?.type)) {
    if (Array.isArray(entry.parkedTools) && entry.parkedTools.length > 0) void turnQueue.markParked(entry.queueSlotKey);
    else void turnQueue.markUnparked(entry.queueSlotKey);
  }
  const events = durableStreamEvents(event, entry.lifecycle);
  entry.lifecycle = durableLifecycleState(entry.lifecycle, event);
  if (event.type === 'plan') entry.livePlan = event.plan;
  if (event.type === 'tool_previews') entry.liveToolPreviews = Array.isArray(event.items) ? event.items : [];
  const projected = entry.turnProjection.accept(event);
  for (const payload of [...projected, ...events]) for (const listener of entry.listeners || []) listener(payload);
}
function followDurable(entry, submission) {
  if (!entry.running) {
    const observedTurnId = entry.turn.turnId || entry.input?.turnId || null;
    entry.listeners = new Set();
    entry.lifecycle = null;
    entry.parkedTools = [];
    entry.pendingApprovals = [];
    entry.runningSubmissionId = submission?.id ?? null;
    entry.turnProjection = createDurableTurnProjection();
    entry.turnProjectionTurnId = observedTurnId;
    entry.livePlan = entry.turn.plan ?? null;
    entry.liveToolPreviews = [];
    const ready = Promise.withResolvers();
    entry.turnProjectionReady = ready.promise;
    entry.running = durable.wait(entry, submission, {onEvent:event=>{
      emitDurable(entry,event);
      if (event.type === 'snapshot') ready.resolve();
    }})
      .finally(()=>{
        ready.resolve();
        entry.running=null;
        entry.runningSubmissionId=null;
        entry.lifecycle=null;
        entry.parkedTools=[];
        entry.pendingApprovals=[];
        entry.liveToolPreviews=[];
        if (entry.turnProjectionTurnId === observedTurnId) entry.turnProjectionTurnId = null;
        const slotKey = entry.queueSlotKey;
        entry.queueSlotKey = null;
        if (slotKey) void turnQueue.release(slotKey);
      });
    // Observers may disconnect; the official task and its completion persist.
    entry.running.catch(error=>console.error(`agent-host: durable wait ${error.reason || error.message}`));
  }
  return entry.running;
}

async function waitForDurableProjection(entry) {
  if (entry.turnProjection?.initialized || !entry.turnProjectionReady) return;
  // Only wait for the initial official snapshot, never the model's completion.
  // On storage delay/failure omit streamed instead of publishing a false empty value.
  let timer;
  try {
    await Promise.race([entry.turnProjectionReady, new Promise(resolve => {
      timer = setTimeout(resolve, 1000);
    })]);
  } finally { clearTimeout(timer); }
}

const instanceProof = () => computeInstanceProof(INSTANCE_NONCE);
const instanceOK = (req) => checkInstanceOK(req, INSTANCE_NONCE);
const authorized = (req) => checkAuthorized(req, {
  instanceNonce: INSTANCE_NONCE,
  hostToken: HOST_TOKEN,
  allowedOrigin: ALLOWED_ORIGIN,
  listenPipe: LISTEN_PIPE,
});
const respondStoreError = (res, error) => writeStoreError(res, error, isCorruptSessionArtifactError);

function anySessionBusy() {
  for (const entry of durable.sessions.values()) if (durable.isEntryBusy(entry)) return true;
  return false;
}

const turnRoutes = createTurnRouteHandlers({
  durable,
  legacy: effectiveLegacy,
  ops,
  turnQueue,
  currentId,
  liveEntry,
  followDurable,
  waitForDurableProjection,
  ensureDescriptorsLoaded,
  syncExtensionsIfChanged,
  getProviderReason,
  modelApi: MODEL_API,
  modelId: MODEL_ID,
  inputModalities: INPUT_MODALITIES,
  parkedHeartbeatMs: PARKED_HEARTBEAT_MS,
  personalizationDataDir: DATA_DIR,
});

const handleSessionRoute = createSessionRouteHandler({
  durable,
  legacy: effectiveLegacy,
  ops,
  turnQueue,
  getExtensionHost,
  ensureDescriptorsLoaded,
  syncExtensionsIfChanged,
  liveEntry,
  isLiveEntryBusy,
  ownsSession,
  followDurable,
  getProviderReason,
  multiTenant: MULTI_TENANT,
  dataDir: DATA_DIR,
});

async function handleAuthenticatedRequest(req, res, url, tenantKey) {
  try {
    if (await handleSessionRoute(req, res, url, tenantKey)) return;
    if (req.method === 'GET' && url.pathname === '/history') {
      await turnRoutes.handleHistoryRoute(url, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/signals') {
      await handleSignalsRoute(req, res, { durable, ops, ensureDescriptorsLoaded, followDurable });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/events') {
      await handleEventsRoute(req, res, {
        durable,
        ops,
        ensureDescriptorsLoaded,
        currentId,
        followDurable,
        getProviderReason,
        readOnlyMode: READ_ONLY_MODE,
        modelApi: MODEL_API,
        modelId: MODEL_ID,
        inputModalities: INPUT_MODALITIES,
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/turns') {
      await turnRoutes.handleTurnsRoute(req, res);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/turns/stream') {
      await turnRoutes.handleTurnStreamRoute(url, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/chat') {
      await turnRoutes.handleChatRoute(req, res);
      return;
    }
    respond(res, 404, { code: 404, reason: 'not_found' });
  } catch (error) {
    if (!res.headersSent && req._turnAdmissionPending && !req._turnActiveCommitted) {
      res.setHeader('X-Beeftv-Turn-Admission', 'rejected');
    }
    if (error?.tooLarge) { respond(res, 413, { code: 413, reason: 'body_too_large' }); return; }
    if (!res.headersSent && Number.isInteger(error?.status) && error?.reason) {
      respond(res, error.status, { code: error.status, reason: error.reason });
      return;
    }
    if (!res.headersSent && respondStoreError(res, error)) return;
    console.error(`agent-host: 请求失败 ${error?.message || error}`);
    if (!res.headersSent) { respond(res, 500, { code: 500, reason: 'internal_error', message: String(error?.message || error) }); }
    else {
      if (!res.destroyed) {
        sendLine(res, res.durableTurn ? {type:'observer_error',reason:error.reason || 'interrupted'} :
          { type: 'turn_end', reply: '', toolCalls: [], change: null, proposals: [], error: String(error?.message || error), cancelled: false });
        res.end();
      }
    }
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const auth = authorized(req);
  if (url.pathname !== '/health' && !auth.ok) {
    respond(res, 403, { code: 403, reason: auth.reason });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    if (!instanceOK(req)) { respond(res, 403, { code: 403, reason: 'instance_mismatch' }); return; }
    if (ops.descriptors.size === 0) {
      void ensureDescriptorsLoaded().catch(() => {});
    }
    const proof = instanceProof();
    const healthOk = MULTI_TENANT ? true : !providerReason;
    if (MULTI_TENANT) {
      respond(res, 200, {
        ok: healthOk,
        multiTenant: true,
        hostedMode: HOSTED_MODE,
        storage: STORAGE_MODE,
        runId: RUN_ID,
        instance: proof || undefined,
        operations: ops.descriptors.size,
        readOnly: READ_ONLY_MODE,
        requests: {
          perTurnRequests: MAX_REQUESTS_PER_TURN,
          perTurnToolSteps: MAX_TOOL_STEPS_PER_TURN,
          lifetimeBudget: lifetimeBudget.limit,
        },
        concurrency: turnQueue.stats(),
      });
      return;
    }
    const persistenceSummary = durable.sessions.size === 0 ? 'ok' : [...new Set([...durable.sessions.values()].map((entry) => entry.persistence))].join(',');
    respond(res, 200, { ok: healthOk, reason: providerReason || undefined,
      multiTenant: false, hostedMode: HOSTED_MODE, storage: STORAGE_MODE,
      sessions: durable.sessions.size, busy: anySessionBusy(), model: MODEL?.id || MODEL_ID, api: MODEL_API,
      supportedThinkingLevels: MODEL ? getSupportedThinkingLevels(MODEL) : [],
      baseUrl: MODEL?.baseUrl || BASE_URL, persistence: persistenceSummary, runId: RUN_ID,
      instance: proof || undefined,
      requests: { dispatched: getDispatched(), perTurnRequests: MAX_REQUESTS_PER_TURN, perTurnToolSteps: MAX_TOOL_STEPS_PER_TURN,
        lifetimeBudget: lifetimeBudget.limit, lifetimeUsed: lifetimeBudget.used },
      operations: ops.descriptors.size, readOnly: READ_ONLY_MODE, lastOutbound: outbound.at(-1) || null });
    return;
  }
  const tenantKey = extractTenantKey(req);
  if (MULTI_TENANT && !tenantKey) {
    respond(res, 400, { code: 400, reason: 'missing_tenant_key' });
    return;
  }
  const opsForwardHeaders = extractOpsForwardHeaders(req);
  await runWithRequestContext({ tenantKey, opsForwardHeaders, runtimeAuth: null }, () =>
    handleAuthenticatedRequest(req, res, url, tenantKey));
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  turnQueue.beginDrain();
  await turnQueue.dispose().catch(() => {});
  try {
    const released = await durable.disposeAll();
    console.error(`agent-host: 关闭，释放 ${released} 个会话`);
  } catch (error) {
    console.error(`agent-host: 关闭时释放会话失败 ${error?.message || error}`);
  }
  for (const host of [defaultExtensionHost, ...tenantExtensionHosts.values()]) {
    await host.mcpController.closeAll().catch(() => {});
  }
  await closeSharedPhotonImages().catch(() => {});
  await hostTelemetry.close();
  await pgPool?.end().catch(() => {});
  await new Promise((resolve) => server.close(() => resolve()));
  process.exit(0);
}
process.once('SIGTERM', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });
if (LIFETIME_STDIN) {
  process.stdin.resume();
  process.stdin.on('end', () => { void shutdown(); });
  process.stdin.on('error', () => { void shutdown(); });
}

await initializeModel();
function onListen() {
  const bound = server.address();
  const endpoint = typeof bound === 'string'
    ? 'local-pipe'
    : `http://127.0.0.1:${bound && typeof bound === 'object' ? bound.port : PORT}`;
  console.log(`agent-host 已启动 ${endpoint} model=${MODEL?.id || MODEL_ID} api=${MODEL_API} baseUrl=${MODEL?.baseUrl || BASE_URL} ops=${OPS_URL} readOnly=${READ_ONLY_MODE} reason=${providerReason || 'ok'}`);
  // 能力发现、插件包和外部 MCP 连接可能耗时数十秒，不得阻塞 server.listen() 和 Go 就绪探针。
  // /health 也会在 descriptors 为空时触发重试，所以这里失败不影响宿主就绪。
  void ensureDescriptorsLoaded()
    .then((count) => console.error(`agent-host: 载入 ${count} 个操作（readOnly=${READ_ONLY_MODE}）`))
    .catch((error) => console.error(`agent-host: 能力发现失败（稍后可重试）：${error?.message || error}`));
  // 多租户模式下不运行无租户上下文的全局扩展同步，避免未隔离的启动同步请求。
  if (!MULTI_TENANT) void syncExtensionsIfChanged();
}
if (LISTEN_FD > 0) server.listen({ fd: LISTEN_FD }, onListen);
else if (LISTEN_PIPE) {
  if (process.platform !== 'win32' && LISTEN_PIPE.endsWith('.sock')) {
    try { fs.unlinkSync(LISTEN_PIPE); } catch { /* ignore ENOENT */ }
  }
  server.listen(LISTEN_PIPE, onListen);
}
else server.listen(PORT, '127.0.0.1', onListen);
