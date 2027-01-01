// Multi-tenant request context, allowlisted ops identity forwarding,
// per-request runtimeAuth normalization, and dynamic pi-ai provider bridge.
import { AsyncLocalStorage } from 'node:async_hooks';
import { getApiProvider } from '@earendil-works/pi-ai/compat';
import {
  normalizeHostHeaders,
  normalizeReasoningEfforts,
  parseHostBaseUrlEnv,
  providerRegistration,
} from './canvas-turn.mjs';
import { normalizeInputModalities } from './extensions/pi-creative-media/media-payload.mjs';

export const TENANT_KEY_HEADER = 'x-beeftv-tenant-key';
export const RUNTIME_AUTH_HEADER = 'x-beeftv-runtime-auth';
const MAX_RUNTIME_AUTH_HEADER_BYTES = 64 * 1024;

// Strict allowlist of user/team/session identity headers forwarded from Go gateway to Go /api/ops.
export const ALLOWED_OPS_FORWARD_HEADERS = new Map([
  ['x-beeftv-user-id', 'X-Beeftv-User-Id'],
  ['x-beeftv-team-id', 'X-Beeftv-Team-Id'],
  ['x-beeftv-web-session-token', 'X-Beeftv-Web-Session-Token'],
  ['x-beeftv-locale', 'X-BeefTV-Locale'],
]);

export const requestContextStore = new AsyncLocalStorage();
let nextRequestSeq = 0;

export function nextRequestSequence() {
  nextRequestSeq += 1;
  return nextRequestSeq;
}

export function isMultiTenantEnabled(env = process.env) {
  return String(env?.BEEFTV_AGENT_MULTI_TENANT || '').trim() === '1';
}

export function storageBackendMode(env = process.env) {
  return String(env?.BEEFTV_AGENT_STORAGE || '').trim().toLowerCase() === 'postgres' ? 'postgres' : 'sqlite';
}

export function extractTenantKey(req) {
  const raw = req?.headers?.[TENANT_KEY_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed.length > 256 || /[\r\n\0]/.test(trimmed)) return '';
  return trimmed;
}

export function extractOpsForwardHeaders(req) {
  return normalizeOpsForwardHeaders(req?.headers);
}

export function extractRuntimeAuthHeader(req) {
  const raw = req?.headers?.[RUNTIME_AUTH_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed.length > MAX_RUNTIME_AUTH_HEADER_BYTES || /[\r\n\0]/.test(trimmed)) {
    return null;
  }
  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
    if (!decoded) return null;
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return normalizeRuntimeAuth(parsed);
  } catch {
    return null;
  }
}

export function attachEntryEphemeralContext(entry, {
  tenantKey = '',
  runtimeAuth = null,
  opsForwardHeaders = undefined,
  reqSeq = 0,
} = {}) {
  if (!entry || typeof entry !== 'object') return;
  const seq = Number.isInteger(reqSeq) && reqSeq > 0
    ? reqSeq
    : (Number(requestContextStore.getStore()?._reqSeq) || Number(entry._reqSeq) || nextRequestSequence());
  if (seq < Number(entry._reqSeq || 0)) return;
  entry._reqSeq = seq;
  if (tenantKey && !entry.tenantKey) entry.tenantKey = tenantKey;
  if (runtimeAuth) entry.runtimeAuth = promoteCatalogModel(mergeRuntimeAuth(entry.runtimeAuth, runtimeAuth), entry._activeModelId);
  if (opsForwardHeaders !== undefined && opsForwardHeaders !== null) {
    entry.opsForwardHeaders = { ...opsForwardHeaders };
  }
  if (entry.budget && typeof entry.budget === 'object') {
    entry.budget._reqSeq = entry._reqSeq;
    if (entry.tenantKey) entry.budget.tenantKey = entry.tenantKey;
    if (entry.runtimeAuth) entry.budget.runtimeAuth = entry.runtimeAuth;
    if (opsForwardHeaders !== undefined && opsForwardHeaders !== null) {
      entry.budget.opsForwardHeaders = { ...(entry.opsForwardHeaders || {}) };
    }
  }
}

export function promoteCatalogModel(runtimeAuth, targetModelId) {
  if (!runtimeAuth || runtimeAuth.modelExplicit) return runtimeAuth || null;
  const wanted = String(targetModelId || '').trim();
  if (!wanted || runtimeAuth.modelId === wanted) return runtimeAuth;
  const match = Array.isArray(runtimeAuth.catalogModels)
    ? runtimeAuth.catalogModels.find((m) => String(m?.modelId || '').trim() === wanted)
    : null;
  if (!match) return runtimeAuth;
  return {
    ...runtimeAuth,
    modelId: match.modelId,
    modelApi: match.modelApi || runtimeAuth.modelApi,
    modelExplicit: true,
    inputModalities: match.inputModalities || runtimeAuth.inputModalities,
    reasoningEfforts: match.reasoningEfforts || runtimeAuth.reasoningEfforts,
  };
}

export function mergeRuntimeAuth(existing, incoming) {
  if (!incoming) return existing || null;
  if (!existing || incoming.modelExplicit) return incoming;
  return {
    ...existing,
    baseUrl: incoming.baseUrl || existing.baseUrl,
    isRawBaseUrl: typeof incoming.isRawBaseUrl === 'boolean' ? incoming.isRawBaseUrl : existing.isRawBaseUrl,
    apiKey: incoming.apiKey || existing.apiKey,
    customHeaders: incoming.customHeaders !== undefined ? incoming.customHeaders : existing.customHeaders,
    ...(incoming.catalogModels?.length ? { catalogModels: incoming.catalogModels } : {}),
  };
}

export function normalizeOpsForwardHeaders(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const canonical = ALLOWED_OPS_FORWARD_HEADERS.get(String(k || '').trim().toLowerCase());
    if (!canonical) continue;
    const rawVal = Array.isArray(v) ? v[0] : v;
    const value = String(rawVal ?? '').trim();
    if (!value || value.length > 4096 || !/^[\t\x20-\x7e]+$/.test(value)) continue;
    out[canonical] = value;
  }
  return out;
}

export function normalizeRuntimeAuth(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const modelId = String(raw.modelId || '').trim();
  const modelApi = String(raw.modelApi || 'openai-completions').trim();
  const parsedBase = parseHostBaseUrlEnv(String(raw.baseUrl || ''));
  const isRawBaseUrl = typeof raw.isRawBaseUrl === 'boolean' ? raw.isRawBaseUrl : parsedBase.isRaw;
  const rawApiKey = String(raw.apiKey || '');
  const apiKey = rawApiKey.trim() ? rawApiKey : '';
  const customHeaders = normalizeHostHeaders(raw.headers);
  const maxTokens = Number(raw.maxTokens || 0);
  const contextWindow = Number(raw.contextWindow || 0);
  const inputModalities = normalizeInputModalities(raw.inputModalities || '');
  const reasoningEfforts = normalizeReasoningEfforts(raw.reasoningEfforts || '');
  const modelExplicit = typeof raw.modelExplicit === 'boolean' ? raw.modelExplicit : Boolean(modelId);
  const catalogModels = [];
  if (Array.isArray(raw.catalogModels)) {
    const seenIds = new Set();
    for (const item of raw.catalogModels) {
      const cid = String(item?.modelId || '').trim();
      if (!cid || seenIds.has(cid)) continue;
      seenIds.add(cid);
      catalogModels.push({
        modelId: cid,
        modelApi: String(item?.modelApi || 'openai-completions').trim(),
        inputModalities: normalizeInputModalities(item?.inputModalities || ''),
        reasoningEfforts: normalizeReasoningEfforts(item?.reasoningEfforts || ''),
      });
    }
  }
  return {
    modelId,
    modelApi,
    modelExplicit,
    baseUrl: parsedBase.baseUrl,
    isRawBaseUrl,
    apiKey,
    customHeaders,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 0,
    contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 0,
    inputModalities,
    reasoningEfforts,
    ...(catalogModels.length > 0 ? { catalogModels } : {}),
  };
}

export function scopeKeyForCanvas(canvasId, tenantKey = '') {
  const cleanCanvas = String(canvasId || '').trim();
  const cleanTenant = String(tenantKey || '').trim();
  if (!cleanTenant) return cleanCanvas;
  return JSON.stringify([cleanTenant, cleanCanvas]);
}

function sameStringMap(a, b) {
  const keysA = Object.keys(a || {});
  const keysB = Object.keys(b || {});
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b || {}, key) || a[key] !== b[key]) return false;
  }
  return true;
}

export function getRequestContext() {
  return requestContextStore.getStore() || null;
}

// Single-ALS view exposing the active turn budget stored inside requestContextStore
// while keeping the { getStore, run } contract shared with standalone test harnesses.
export function createBudgetContextView(store = requestContextStore) {
  return {
    getStore: () => store.getStore()?.budget || null,
    run: (budget, fn) => {
      const current = store.getStore() || null;
      const currentSeq = Number(current?._reqSeq || 0);
      const budgetSeq = Number.isInteger(budget?._reqSeq) && budget._reqSeq > 0 ? budget._reqSeq : 0;
      const sameTenant = !current?.tenantKey || !budget?.tenantKey || current.tenantKey === budget.tenantKey;
      if (!current || !sameTenant || budgetSeq > currentSeq) {
        const fallback = sameTenant ? current : null;
        const next = {
          tenantKey: budget?.tenantKey || fallback?.tenantKey || '',
          runtimeAuth: budget?.runtimeAuth ?? fallback?.runtimeAuth ?? null,
          opsForwardHeaders: budget?.opsForwardHeaders
            ? { ...budget.opsForwardHeaders }
            : (fallback?.opsForwardHeaders ? { ...fallback.opsForwardHeaders } : {}),
          budget,
          _reqSeq: budgetSeq || currentSeq || nextRequestSequence(),
        };
        return store.run(next, fn);
      }
      const next = {
        ...current,
        budget,
        _reqSeq: currentSeq || nextRequestSequence(),
        ...(budget?.tenantKey && !current.tenantKey ? { tenantKey: budget.tenantKey } : {}),
        ...(budget?.runtimeAuth && !current.runtimeAuth ? { runtimeAuth: budget.runtimeAuth } : {}),
        ...(budget?.opsForwardHeaders && !current.opsForwardHeaders ? { opsForwardHeaders: { ...budget.opsForwardHeaders } } : {}),
      };
      return store.run(next, fn);
    },
  };
}

export function runWithRequestContext(ctx, fn) {
  const base = ctx && typeof ctx === 'object' ? ctx : {};
  const next = Number.isInteger(base._reqSeq) && base._reqSeq > 0
    ? base
    : { ...base, _reqSeq: nextRequestSequence() };
  return requestContextStore.run(next, fn);
}

export function runWithMergedContext(patch, fn) {
  const current = requestContextStore.getStore() || {};
  const nextSeq = Number.isInteger(patch?._reqSeq) && patch._reqSeq > 0
    ? patch._reqSeq
    : (Number(current._reqSeq) || nextRequestSequence());
  const next = {
    ...current,
    ...(patch || {}),
    _reqSeq: nextSeq,
    opsForwardHeaders: {
      ...(current.opsForwardHeaders || {}),
      ...(patch?.opsForwardHeaders || {}),
    },
  };
  return requestContextStore.run(next, fn);
}

export function runWithEntryContext(entry, fn) {
  if (!entry) return fn();
  const current = requestContextStore.getStore();
  const entrySeq = Number(entry._reqSeq || 0);
  const currentSeq = Number(current?._reqSeq || 0);
  if (current && (!entry.tenantKey || current.tenantKey === entry.tenantKey)) {
    if (entrySeq > currentSeq) {
      return requestContextStore.run({
        tenantKey: entry.tenantKey || current.tenantKey || '',
        opsForwardHeaders: entry.opsForwardHeaders ? { ...entry.opsForwardHeaders } : {},
        runtimeAuth: entry.runtimeAuth || null,
        ...(current.budget ? { budget: current.budget } : {}),
        _reqSeq: entrySeq,
      }, fn);
    }
    if (currentSeq > entrySeq) {
      const fallbackAuth = promoteCatalogModel(mergeRuntimeAuth(entry.runtimeAuth, current.runtimeAuth), entry._activeModelId);
      if (fallbackAuth === current.runtimeAuth) return fn();
      return requestContextStore.run({ ...current, runtimeAuth: fallbackAuth }, fn);
    }
    const mergedOps = {
      ...(entry.opsForwardHeaders || {}),
      ...(current.opsForwardHeaders || {}),
    };
    const mergedAuth = promoteCatalogModel(mergeRuntimeAuth(entry.runtimeAuth, current.runtimeAuth), entry._activeModelId);
    if (mergedAuth === current.runtimeAuth && sameStringMap(mergedOps, current.opsForwardHeaders)) {
      return fn();
    }
    return requestContextStore.run({ ...current, opsForwardHeaders: mergedOps, runtimeAuth: mergedAuth }, fn);
  }
  return requestContextStore.run({
    tenantKey: entry.tenantKey || '',
    opsForwardHeaders: entry.opsForwardHeaders ? { ...entry.opsForwardHeaders } : {},
    runtimeAuth: entry.runtimeAuth || null,
    _reqSeq: entrySeq || nextRequestSequence(),
  }, fn);
}

export function resolveActiveContext(turnBudgetContext) {
  const reqCtx = requestContextStore.getStore() || null;
  const budgetCtx = turnBudgetContext?.getStore?.() || null;
  const reqSeq = Number(reqCtx?._reqSeq || 0);
  const budgetSeq = Number(budgetCtx?._reqSeq || 0);
  if (budgetCtx && budgetSeq > reqSeq) {
    return {
      tenantKey: String(budgetCtx.tenantKey || reqCtx?.tenantKey || '').trim(),
      opsForwardHeaders: { ...(budgetCtx.opsForwardHeaders || {}) },
      runtimeAuth: budgetCtx.runtimeAuth || reqCtx?.runtimeAuth || null,
    };
  }
  if (reqCtx && reqSeq > budgetSeq) {
    return {
      tenantKey: String(reqCtx.tenantKey || budgetCtx?.tenantKey || '').trim(),
      opsForwardHeaders: { ...(reqCtx.opsForwardHeaders || {}) },
      runtimeAuth: reqCtx.runtimeAuth || budgetCtx?.runtimeAuth || null,
    };
  }
  const tenantKey = String(budgetCtx?.tenantKey || reqCtx?.tenantKey || '').trim();
  const opsForwardHeaders = {
    ...(budgetCtx?.opsForwardHeaders || {}),
    ...(reqCtx?.opsForwardHeaders || {}),
  };
  const runtimeAuth = reqCtx?.runtimeAuth || budgetCtx?.runtimeAuth || null;
  return { tenantKey, opsForwardHeaders, runtimeAuth };
}

export function resolveEntrySnapshot(entry, turnBudgetContext) {
  const reqCtx = requestContextStore.getStore() || null;
  const budgetCtx = turnBudgetContext?.getStore?.() || null;
  const reqSeq = Number(reqCtx?._reqSeq || 0);
  const budgetSeq = Number(budgetCtx?._reqSeq || 0);
  const entrySeq = Number(entry?._reqSeq || 0);
  if (entry && entrySeq > Math.max(reqSeq, budgetSeq)) {
    return {
      tenantKey: String(entry.tenantKey || reqCtx?.tenantKey || '').trim(),
      opsForwardHeaders: { ...(entry.opsForwardHeaders || {}) },
      runtimeAuth: entry.runtimeAuth || null,
      _reqSeq: entrySeq,
    };
  }
  if (budgetCtx && budgetSeq > reqSeq) {
    return {
      tenantKey: String(budgetCtx.tenantKey || entry?.tenantKey || reqCtx?.tenantKey || '').trim(),
      opsForwardHeaders: { ...(budgetCtx.opsForwardHeaders || {}) },
      runtimeAuth: budgetCtx.runtimeAuth || entry?.runtimeAuth || null,
      _reqSeq: budgetSeq,
    };
  }
  if (reqCtx && reqSeq > budgetSeq) {
    const sameTenant = !entry?.tenantKey || !reqCtx.tenantKey || reqCtx.tenantKey === entry.tenantKey;
    return {
      tenantKey: String((sameTenant ? reqCtx.tenantKey : entry?.tenantKey) || reqCtx.tenantKey || '').trim(),
      opsForwardHeaders: sameTenant ? { ...(reqCtx.opsForwardHeaders || {}) } : { ...(entry?.opsForwardHeaders || {}) },
      runtimeAuth: (sameTenant ? reqCtx.runtimeAuth : null) || entry?.runtimeAuth || null,
      _reqSeq: sameTenant ? reqSeq : entrySeq,
    };
  }
  const active = resolveActiveContext(turnBudgetContext);
  return {
    tenantKey: active.tenantKey || String(entry?.tenantKey || '').trim(),
    opsForwardHeaders: Object.keys(active.opsForwardHeaders || {}).length > 0
      ? active.opsForwardHeaders
      : { ...(entry?.opsForwardHeaders || {}) },
    runtimeAuth: active.runtimeAuth || entry?.runtimeAuth || null,
    _reqSeq: Math.max(reqSeq, budgetSeq, entrySeq),
  };
}

export function stripSecretTurnFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  if (!Object.hasOwn(body, 'runtimeAuth') && !Object.hasOwn(body, 'opsForwardHeaders')) return body;
  const { runtimeAuth: _ignoredAuth, opsForwardHeaders: _ignoredHeaders, ...rest } = body;
  return rest;
}

export function createDynamicBeeftvProvider({ providerId = 'beeftv', getActiveAuth }) {
  const resolveModels = () => {
    const auth = getActiveAuth();
    if (!auth?.modelId || !auth?.baseUrl || !auth?.apiKey) return [];
    const specs = [
      {
        modelId: auth.modelId,
        modelApi: auth.modelApi || 'openai-completions',
        maxTokens: auth.maxTokens,
        contextWindow: auth.contextWindow,
        inputModalities: auth.inputModalities,
        reasoningEfforts: auth.reasoningEfforts,
      },
      ...(Array.isArray(auth.catalogModels) ? auth.catalogModels : []),
    ];
    const out = [];
    const seen = new Set();
    for (const spec of specs) {
      const id = String(spec?.modelId || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const reg = providerRegistration({
        api: spec.modelApi || 'openai-completions',
        baseUrl: auth.baseUrl,
        modelId: id,
        maxTokens: spec.maxTokens || auth.maxTokens,
        contextWindow: spec.contextWindow || auth.contextWindow,
        inputModalities: spec.inputModalities,
        reasoningEfforts: spec.reasoningEfforts,
      });
      for (const m of reg.models) {
        out.push({
          ...m,
          provider: providerId,
          api: reg.api,
          baseUrl: reg.baseUrl,
        });
      }
    }
    return out;
  };
  return {
    id: providerId,
    name: 'BeefTV',
    auth: {
      apiKey: {
        name: 'BeefTV Request Auth',
        check: async () => (getActiveAuth()?.apiKey ? { type: 'api_key', source: 'request' } : undefined),
        resolve: async () => {
          const auth = getActiveAuth();
          if (!auth?.apiKey) return undefined;
          return {
            auth: {
              apiKey: auth.apiKey,
              ...(auth.baseUrl ? { baseUrl: auth.baseUrl } : {}),
              ...(Array.isArray(auth.customHeaders) && auth.customHeaders.length
                ? { headers: Object.fromEntries(auth.customHeaders) }
                : auth.customHeaders && !Array.isArray(auth.customHeaders) && Object.keys(auth.customHeaders).length
                  ? { headers: auth.customHeaders }
                  : {}),
            },
            source: 'request',
          };
        },
      },
    },
    getModels: resolveModels,
    getAllModels: resolveModels,
    stream: (model, context, options) => {
      const impl = getApiProvider(model.api);
      if (!impl) throw new Error(`No API provider registered for api: ${model.api}`);
      return impl.stream(model, context, options);
    },
    streamSimple: (model, context, options) => {
      const impl = getApiProvider(model.api);
      if (!impl) throw new Error(`No API provider registered for api: ${model.api}`);
      return impl.streamSimple(model, context, options);
    },
  };
}
