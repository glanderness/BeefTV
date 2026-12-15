// 局部模型请求 Fetch 包装器：通过 provider.stream / streamSimple 的 options.fetch 注入，
// 绝不覆写进程级 globalThis.fetch，同时在真实出站边界保留 URL 改写、原生素材二次鉴权、
// 请求预算硬拒绝、派发诊断账本、自定义请求头与 SSE 进展空闲看门狗。
import { resolveHostModelRequestUrl } from './canvas-turn.mjs';
import { budgetError, spendModelRequest } from './request-budget.mjs';
import { adaptMediaRequest, trustedMediaSources } from './media-content.mjs';
import { nativeSourceKey } from './native-history.mjs';
import { fetchModelWithProgressIdle } from './model-stream-idle.mjs';
import { classifyModelFetchError, classifyModelHttpStatus } from './dispatch-diagnostics.mjs';
import { isStrictEgressActive, resolveSafeEgressTarget, withPinnedEgressDispatch } from './hosted-egress-guard.mjs';
import { resolveActiveContext } from './multitenant-context.mjs';

export function createModelFetchProxy({
  baseUrl,
  isRawBaseUrl,
  modelApi,
  modelId,
  inputModalities = [],
  customHeaders = [],
  turnBudgetContext,
  nativePartStore,
  lifetimeBudget,
  dispatchDiagnostics,
  getOps,
  baseFetch = globalThis.fetch,
  egressEnv = undefined,
  egressLookup = undefined,
}) {
  const outbound = [];
  let dispatched = 0;
  const realFetch = typeof baseFetch === 'function' ? baseFetch : globalThis.fetch;

  const modelFetch = async (input, options = {}) => {
    const budget = turnBudgetContext.getStore();
    const activeCtx = resolveActiveContext(turnBudgetContext);
    const reqAuth = activeCtx.runtimeAuth;
    const effectiveBaseUrl = reqAuth?.baseUrl || baseUrl;
    const effectiveIsRawBaseUrl = reqAuth ? Boolean(reqAuth.isRawBaseUrl) : isRawBaseUrl;
    const effectiveModelApi = reqAuth?.modelApi || modelApi;
    const effectiveModelId = reqAuth?.modelId || modelId;
    const effectiveInputModalities = reqAuth?.inputModalities || inputModalities;
    const effectiveCustomHeaders = reqAuth?.customHeaders || customHeaders;
    let effectiveBaseOrigin = '';
    if (effectiveBaseUrl) {
      try { effectiveBaseOrigin = new URL(effectiveBaseUrl).origin; } catch { effectiveBaseOrigin = ''; }
    }

    const raw = typeof input === 'string' ? input : input.url;
    const resolvedRaw = resolveHostModelRequestUrl(raw, {
      baseUrl: effectiveBaseUrl,
      isRaw: effectiveIsRawBaseUrl,
      api: effectiveModelApi,
    });
    if (resolvedRaw !== raw) {
      input = typeof input === 'string' ? resolvedRaw : new Request(resolvedRaw, input);
    }
    let safeEgressTarget = null;
    if (isStrictEgressActive(egressEnv)) {
      safeEgressTarget = await resolveSafeEgressTarget(resolvedRaw, {
        ...(egressEnv ? { env: egressEnv } : {}),
        ...(egressLookup ? { lookup: egressLookup } : {}),
        label: '模型服务',
      });
      options = { ...options, redirect: 'error' };
    }
    const fetchDispatch = safeEgressTarget
      ? (u, init) => withPinnedEgressDispatch(safeEgressTarget, realFetch, u, init)
      : realFetch;
    let parsed = null;
    try { parsed = new URL(resolvedRaw); } catch { parsed = null; }
    const isModelCall = !!effectiveBaseOrigin && parsed && parsed.origin === effectiveBaseOrigin;
    if (isModelCall) {
      // Transform at the real dispatch boundary; extension errors are caught by pi.
      const ops = getOps();
      let historicalKind = '素材';
      try {
        if (options.body) {
          const payload = JSON.parse(options.body);
          const mediaOptions = {
            api: effectiveModelApi,
            modelId: effectiveModelId,
            inputModalities: effectiveInputModalities,
            nativePartStore,
            unpinnedSignatures: budget?.unpinnedSignatures,
          };
          for (const source of trustedMediaSources(payload, mediaOptions)) {
            historicalKind = source.mediaKind;
            if (!budget?.turnId || !budget.canvasId) throw new Error('media_authorization_missing');
            let actual;
            if (budget.sessionId) {
              const sourceKey = nativeSourceKey(source);
              const pinned = budget.nativeHistory?.origins.get(`${source.toolCallId}:${sourceKey}`)
                || (!source.toolCallId && source.originTurnId
                  ? budget.nativeHistory?.byOriginSource?.get(`${source.originTurnId}:${sourceKey}`)
                  : undefined)
                || (!source.toolCallId && !source.originTurnId
                  ? budget.nativeHistory?.bySource?.get(sourceKey)
                  : undefined);
              if (!pinned || (source.originTurnId && source.originTurnId !== pinned.originTurnId)) throw new Error('native_history_requires_reference');
              const { toolCallId, originTurnId, ...nativeSource } = source;
              await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(pinned.originTurnId)}/bind-session`, { sessionId: budget.sessionId, historical: pinned.historical, currentTurnId: budget.turnId, source: nativeSource });
              actual = await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(budget.turnId)}/native-rehydrate`, { sessionId: budget.sessionId, originTurnId: pinned.originTurnId, source: nativeSource });
            } else {
              actual = (await ops.opsRequest('POST', '/ops/media.overview', {
                params: {
                  canvasId: source.canvasId,
                  ...(source.nodeId ? { nodeId: source.nodeId } : source.assetId ? { assetId: source.assetId } : {}),
                  resourceId: source.resourceId,
                },
              }, undefined, budget.turnId)).result;
            }
            if (actual.source.version !== source.version) throw new Error('media_content_changed');
          }
          options = { ...options, body: JSON.stringify(adaptMediaRequest(payload, mediaOptions)) };
        }
      } catch (error) {
        const failure = { reason: error.reason || 'native_history_unavailable', message: `历史${historicalKind}已不可用，请在新对话重新添加这份素材后再试。` };
        if (budget) budget.failure = failure;
        return new Response(JSON.stringify({ error: { message: failure.message, type: 'invalid_request_error', code: failure.reason } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      if (budget?.generation?.aborted || options.signal?.aborted) {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      }
      if (budget?.generation && !budget.generation.durable) budget.generation.modelEpoch = budget.generation.intentEpoch;
      const turn = spendModelRequest(budget);
      if (!turn.allowed) {
        if (budget) budget.failure = turn;
        throw budgetError(turn);
      }
      const lifetime = lifetimeBudget.reserve();
      if (!lifetime.allowed) {
        if (budget) { budget.requests -= 1; budget.failure = lifetime; }
        throw budgetError(lifetime);
      }
      dispatched += 1;
      let bodyModel = null;
      try { bodyModel = JSON.parse(options.body || '{}').model || null; } catch { /* 非 JSON body */ }
      const entry = {
        at: new Date().toISOString(),
        dispatchIndex: dispatched,
        origin: parsed.origin,
        path: parsed.pathname,
        model: bodyModel,
        turnId: budget?.turnId,
        canvasId: budget?.canvasId,
        sessionId: budget?.sessionId,
        requestId: budget?.requestId,
      };
      outbound.push(entry);
      if (outbound.length > 200) outbound.shift();
      dispatchDiagnostics.record(entry);
      if (Array.isArray(effectiveCustomHeaders) && effectiveCustomHeaders.length > 0) {
        const merged = new Headers(typeof input !== 'string' ? input.headers : undefined);
        if (options.headers) {
          new Headers(options.headers).forEach((value, key) => merged.set(key, value));
        }
        for (const [name, value] of effectiveCustomHeaders) {
          merged.set(name, value);
        }
        options = { ...options, headers: merged };
      }
      const startedAt = Date.now();
      return await fetchModelWithProgressIdle(input, options, {
        fetch: fetchDispatch,
        onSettled: ({ ok, httpStatus, error }) => {
          dispatchDiagnostics.record({
            ...entry,
            status: ok ? 'ok' : 'error',
            ...(httpStatus ? { httpStatus } : {}),
            reason: error ? classifyModelFetchError(error) : classifyModelHttpStatus(httpStatus),
            durationMs: Date.now() - startedAt,
          });
        },
      });
    }
    return fetchDispatch(input, options);
  };

  return {
    fetch: modelFetch,
    outbound,
    getDispatched: () => dispatched,
  };
}

// 将局部 modelFetch 仅注入目标 provider 的 stream / streamSimple options.fetch，不触碰全局 fetch。
export function wrapProviderWithModelFetch(provider, modelFetch, runInContext = (fn) => fn()) {
  if (!provider || typeof provider !== 'object') return provider;
  const wrapMethod = (fn) => {
    if (typeof fn !== 'function') return fn;
    return (model, context, options) => runInContext(() => fn.call(provider, model, context, {
      ...(options && typeof options === 'object' ? options : {}),
      fetch: options?.fetch ?? modelFetch,
    }));
  };
  return {
    ...provider,
    ...(typeof provider.stream === 'function' ? { stream: wrapMethod(provider.stream) } : {}),
    ...(typeof provider.streamSimple === 'function' ? { streamSimple: wrapMethod(provider.streamSimple) } : {}),
  };
}
