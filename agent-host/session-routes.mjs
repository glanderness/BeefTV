// Durable 会话管理、同步、取消/插话/压缩与扩展控制路由：
// 从 server.mjs 拆出以保持 HTTP 入口清晰且满足文件行数预算。
import crypto from 'node:crypto';
import { isCorruptSessionArtifactError, isDurableSessionId } from './durable-session-owner.mjs';
import { appendExternalReferencesToContent } from './canvas-turn.mjs';
import { attachmentContent } from './media-content.mjs';
import { prepareUserMessageBody } from './personalization.mjs';
import { readJsonBody, respond } from './http-utils.mjs';
import {
  attachEntryEphemeralContext,
  getRequestContext,
  mergeRuntimeAuth,
  normalizeOpsForwardHeaders,
  normalizeRuntimeAuth,
  runWithMergedContext,
  stripSecretTurnFields,
} from './multitenant-context.mjs';

export function createSessionRouteHandler({
  durable,
  legacy,
  ops,
  turnQueue = null,
  getExtensionHost,
  ensureDescriptorsLoaded,
  syncExtensionsIfChanged,
  liveEntry,
  isLiveEntryBusy,
  ownsSession,
  followDurable,
  getProviderReason,
  multiTenant,
  dataDir,
}) {
  return async function handleSessionRoute(req, res, url, tenantKey) {
    if (req.method === 'GET' && url.pathname === '/tools') {
      await ensureDescriptorsLoaded().catch(() => {});
      await syncExtensionsIfChanged(tenantKey);
      const extHost = getExtensionHost(tenantKey);
      const canvasId = url.searchParams.get('canvasId') || '';
      const entry = canvasId ? liveEntry(canvasId) : null;
      const extensionToolNames = [...extHost.pluginController.getToolNames(), ...extHost.mcpController.getToolNames()];
      respond(res, 200, {
        canvasId,
        activeTools: entry ? entry.toolNames : extensionToolNames,
        known: [...new Set([...ops.descriptors.keys(), ...extensionToolNames])],
      });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/plugins') {
      const extHost = getExtensionHost(tenantKey);
      const pendingPluginSync = extHost.pluginSync.waitIfInFlight();
      if (pendingPluginSync) await pendingPluginSync;
      respond(res, 200, {
        packages: extHost.pluginController.listLoaded(),
        errors: extHost.pluginController.getErrors(),
      });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/plugins/reload') {
      const extHost = getExtensionHost(tenantKey);
      const body = await readJsonBody(req);
      const reloaded = await extHost.pluginController.reload(Array.isArray(body.packages) ? body.packages : undefined);
      await extHost.queueExtensionReload();
      respond(res, 200, { ok: true, packages: reloaded.packages, errors: reloaded.errors });
      return true;
    }
    if (url.pathname === '/skill-context' && ['GET', 'POST'].includes(req.method)) {
      const body = req.method === 'POST' ? await readJsonBody(req) : Object.fromEntries(url.searchParams);
      const canvasId = String(body.canvasId || '').trim();
      const requestedSkillSessionId = String(body.sessionId || '').trim();
      if (!canvasId) { respond(res, 400, { reason: 'invalid_request' }); return true; }
      if (req.method === 'GET') {
        if (requestedSkillSessionId && !isDurableSessionId(requestedSkillSessionId)) {
          if (!await ownsSession(canvasId, requestedSkillSessionId)) { respond(res, 404, { code: 404, reason: 'session_not_found' }); return true; }
          respond(res, 200, await ops.opsRequest('GET', `/assistant/runtime/canvases/${encodeURIComponent(canvasId)}/skill-context?sessionId=${encodeURIComponent(requestedSkillSessionId)}`));
          return true;
        }
        if (!requestedSkillSessionId) {
          const resolved = await durable.resolveCurrentSession(canvasId);
          if (!resolved.entry) {
            const query = resolved.sessionId ? `?sessionId=${encodeURIComponent(resolved.sessionId)}` : '';
            respond(res, 200, await ops.opsRequest('GET', `/assistant/runtime/canvases/${encodeURIComponent(canvasId)}/skill-context${query}`));
            return true;
          }
          respond(res, 200, await durable.skillContext(resolved.entry));
          return true;
        }
      }
      const entry = await durable.ensureSession(canvasId, requestedSkillSessionId);
      const result = req.method === 'GET' ? await durable.skillContext(entry) : await durable.changeSkillContext(entry, {
        action: body.action,
        expectedRevision: body.expectedRevision,
        requestId: body.requestId,
        ...(body.pins ? { pins: body.pins } : {}),
      });
      respond(res, 200, result);
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/active-summary') {
      const sessions = [];
      for (const entry of durable.sessions.values()) {
        const canvasId = entry?.canvasId;
        if (!canvasId || !entry || entry.disposed) continue;
        if (multiTenant && tenantKey && entry.tenantKey !== tenantKey) continue;
        const busy = durable.isEntryBusy(entry);
        if (!busy) continue;
        const parkedTools = Array.isArray(entry.parkedTools) ? entry.parkedTools : [];
        const pendingApprovals = parkedTools.filter((item) => item?.approval).map((item) => item.approval);
        const hasGpuPark = parkedTools.some((item) => !item?.approval);
        let phase = 'running';
        if (pendingApprovals.length > 0) phase = 'approval';
        else if (entry.lifecycle?.phase === 'retry') phase = 'retrying';
        else if (hasGpuPark) phase = 'gpu_parked';
        sessions.push({
          canvasId,
          sessionId: entry.sessionId || null,
          turnId: entry.turn?.turnId || entry.input?.turnId || null,
          busy: true,
          phase,
          lifecycle: entry.lifecycle || null,
          parkedCount: parkedTools.length,
          pendingApprovalCount: pendingApprovals.length,
        });
      }
      if (turnQueue?.enabled) {
        for (const item of turnQueue.listQueued(multiTenant ? tenantKey : '')) {
          sessions.push({
            canvasId: item.canvasId,
            sessionId: item.sessionId || null,
            turnId: item.turnId || null,
            busy: true,
            phase: 'queued',
            lifecycle: item.lifecycle || null,
            parkedCount: 0,
            pendingApprovalCount: 0,
          });
        }
      }
      respond(res, 200, { sessions });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/active') {
      const canvasId = String(url.searchParams.get('canvasId') || '');
      const requestedSessionId = String(url.searchParams.get('sessionId') || '').trim();
      const respondWithQueueFallback = (activeResult) => {
        if (!activeResult.busy && turnQueue?.enabled) {
          const queuedRec = turnQueue.findQueuedForCanvas(canvasId, requestedSessionId, multiTenant ? tenantKey : '');
          if (queuedRec) {
            return { sessionId: queuedRec.sessionId, turnId: queuedRec.turnId, busy: true };
          }
        }
        return activeResult;
      };
      const readDurableActive = async (targetSessionId) => {
        const live = liveEntry(canvasId);
        if (live?.sessionId === targetSessionId) {
          const state = await durable.busyState(canvasId);
          return respondWithQueueFallback({ sessionId: live.sessionId, turnId: live.turn.turnId || null, busy: state.busy });
        }
        return durable.withSession(canvasId, targetSessionId, async (entry, isMounted) => {
          const recovery = isMounted
            ? await durable.recoverForRead(entry)
            : await durable.inspectReadOnlyEntry(entry);
          const snap = await durable.historyOf(entry);
          const effectiveActive = recovery.unresumableTurn && snap.active?.requestId === recovery.unresumableTurn.requestId ? null : snap.active;
          return respondWithQueueFallback({ sessionId: targetSessionId, turnId: effectiveActive?.turnId || null, busy: Boolean(effectiveActive) });
        });
      };
      if (requestedSessionId) {
        if (!isDurableSessionId(requestedSessionId)) {
          respond(res, 200, respondWithQueueFallback({ sessionId: requestedSessionId, turnId: null, busy: false }));
          return true;
        }
        respond(res, 200, await readDurableActive(requestedSessionId));
        return true;
      }
      let resolved = await durable.resolveCurrentSession(canvasId, { persist: false, activateDurable: false });
      if (!resolved.sessionId || resolved.kind !== 'durable') {
        respond(res, 200, respondWithQueueFallback({ sessionId: resolved.sessionId, turnId: null, busy: false }));
        return true;
      }
      try {
        respond(res, 200, await readDurableActive(resolved.sessionId));
        return true;
      } catch (error) {
        if (!isCorruptSessionArtifactError(error) && error?.reason !== 'session_not_found') throw error;
        resolved = await durable.resolveCurrentSession(canvasId, { persist: false, activateDurable: false, skipSessionId: resolved.sessionId });
        if (!resolved.sessionId || resolved.kind !== 'durable') {
          respond(res, 200, respondWithQueueFallback({ sessionId: resolved.sessionId, turnId: null, busy: false }));
          return true;
        }
        respond(res, 200, await readDurableActive(resolved.sessionId));
        return true;
      }
    }
    if (req.method === 'GET' && url.pathname === '/internal/sessions/export') {
      const canvasId = String(url.searchParams.get('canvasId') || '').trim();
      if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      const limit = Number(url.searchParams.get('limit') || 10);
      respond(res, 200, await durable.exportSyncSessions(canvasId, { limit }));
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/internal/sessions/import') {
      const body = await readJsonBody(req, 12 * 1024 * 1024);
      const canvasId = String(body.canvasId || '').trim();
      if (!canvasId || !Array.isArray(body.sessions)) {
        respond(res, 400, { code: 400, reason: 'invalid_request' }); return true;
      }
      respond(res, 200, await durable.importSyncSessions(canvasId, body.sessions));
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/sessions') {
      const canvasId = String(url.searchParams.get('canvasId') || '').trim();
      if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      const list = [...(legacy ? await legacy.listCanvasSessions(canvasId) : []), ...await durable.listCanvasSessions(canvasId)];
      const resolved = await durable.resolveCurrentSession(canvasId, { persist: false, activateDurable: false, preloadedList: list });
      const active = resolved.sessionId;
      if (active && !list.some((item) => item.sessionId === active)) {
        list.unshift({ sessionId: active, title: '', updatedAt: new Date().toISOString(), turnCount: 0 });
      }
      respond(res, 200, { currentSessionId: active, sessions: list });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/sessions') {
      const body = await readJsonBody(req);
      const canvasId = String(body.canvasId || '').trim();
      if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      if (await isLiveEntryBusy(canvasId)) { respond(res, 409, { reason: 'session_busy' }); return true; }
      const entry = await durable.createSession(canvasId);
      respond(res, 200, { sessionId: entry.sessionId });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/sessions/activate') {
      const body = await readJsonBody(req);
      const canvasId = String(body.canvasId || '').trim();
      const sessionId = String(body.sessionId || '').trim();
      if (!canvasId || !sessionId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      const currentEntry = liveEntry(canvasId);
      if (currentEntry && currentEntry.sessionId !== sessionId && await isLiveEntryBusy(canvasId)) {
        respond(res, 409, { reason: 'session_busy' }); return true;
      }
      if (isDurableSessionId(sessionId)) {
        const entry = await durable.activateSession(canvasId, sessionId);
        const recovery = await durable.recoverForRead(entry);
        if (recovery.submission) followDurable(entry, recovery.submission);
        respond(res, 200, { sessionId: entry.sessionId }); return true;
      }
      if (!legacy) {
        respond(res, 404, { code: 404, reason: 'session_not_found' }); return true;
      }
      // 旧 JSONL 会话只切换当前指针用于读取展示；执行在下一次发消息时交接给新的 Durable 会话。
      await durable.releaseIdleSession(canvasId);
      legacy.writeCurrentSessionId(canvasId, sessionId);
      respond(res, 200, { sessionId });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/sessions/fork') {
      const body = await readJsonBody(req);
      const canvasId = String(body.canvasId || '').trim();
      const sessionId = String(body.sessionId || '').trim();
      const turnId = String(body.turnId || '').trim();
      if (!canvasId || !sessionId || !turnId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      if (await isLiveEntryBusy(canvasId)) { respond(res, 409, { code: 409, reason: 'session_busy' }); return true; }
      const forked = await durable.forkSession(canvasId, { sessionId, turnId });
      respond(res, 200, forked);
      return true;
    }
    if (req.method === 'DELETE' && (url.pathname === '/sessions' || url.pathname.startsWith('/sessions/'))) {
      const body = await readJsonBody(req);
      const pathSessionId = url.pathname.startsWith('/sessions/') ? decodeURIComponent(url.pathname.slice('/sessions/'.length)) : '';
      const canvasId = String(body.canvasId || url.searchParams.get('canvasId') || '').trim();
      const sessionId = String(body.sessionId || pathSessionId || url.searchParams.get('sessionId') || '').trim();
      if (!canvasId || !sessionId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      if (await isLiveEntryBusy(canvasId)) { respond(res, 409, { code: 409, reason: 'session_busy' }); return true; }
      if (isDurableSessionId(sessionId)) {
        await durable.deleteSession(canvasId, sessionId);
      } else if (legacy) {
        legacy.deleteSession(canvasId, sessionId);
      } else {
        respond(res, 404, { code: 404, reason: 'session_not_found' }); return true;
      }
      const nextActive = (await durable.resolveCurrentSession(canvasId, { persist: true, activateDurable: true })).sessionId;
      respond(res, 200, { deleted: true, sessionId, currentSessionId: nextActive });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/cancel') {
      const body = await readJsonBody(req);
      const canvasId = String(body.canvasId || '').trim();
      if ('requestId' in body || 'sessionId' in body) {
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const requestId = typeof body.requestId === 'string' ? body.requestId : '';
        if (!canvasId || !sessionId || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
        if (!await ownsSession(canvasId, sessionId)) { respond(res, 404, { code: 404, reason: 'session_not_found' }); return true; }
        if (turnQueue?.enabled) {
          const cancelledQ = await turnQueue.cancel({
            canvasId,
            sessionId,
            requestId,
            tenantKey: multiTenant ? tenantKey : '',
          });
          if (cancelledQ.cancelled) {
            respond(res, 202, { accepted: true, state: 'stopped', busy: false });
            return true;
          }
        }
        const result = await durable.cancelRequest(canvasId, sessionId, requestId);
        if (result.state === 'running') {
          const turnId = await durable.fenceStop(result.entry, requestId);
          if (turnId) {
            await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(turnId)}/complete`, {});
            await durable.stop(result.entry, requestId);
          }
        }
        respond(res, 202, { accepted: true, state: result.state === 'running' ? 'stopped' : result.state });
        return true;
      }
      const state = await durable.busyState(canvasId);
      const qTenant = multiTenant ? tenantKey : '';
      let cancelledQueued = false;
      if (!state.entry) {
        if (turnQueue?.enabled) {
          const cancelledQ = await turnQueue.cancel({ canvasId, tenantKey: qTenant });
          if (cancelledQ.cancelled) {
            respond(res, 202, { accepted: true, state: 'stopped', busy: false });
            return true;
          }
        }
        respond(res, 404, { code: 404, reason: 'session_not_found' });
        return true;
      }
      if (state.stoppable) {
        const requestId = state.entry.input?.requestId;
        const turnId = await durable.fenceStop(state.entry, requestId);
        if (turnId) {
          await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(turnId)}/complete`, {});
          await durable.stop(state.entry, requestId);
        }
      }
      if (turnQueue?.enabled) {
        while ((await turnQueue.cancel({ canvasId, tenantKey: qTenant })).cancelled) {
          cancelledQueued = true;
        }
      }
      const afterCancel = await durable.busyState(canvasId);
      const stillQueued = Boolean(turnQueue?.enabled && turnQueue.findQueuedForCanvas(canvasId, '', qTenant));
      respond(res, 202, {
        accepted: true,
        ...(cancelledQueued && !state.stoppable ? { state: 'stopped' } : {}),
        busy: afterCancel.busy || stillQueued,
      });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/steer') {
      const rawBody = await readJsonBody(req);
      const steerOpsHeaders = normalizeOpsForwardHeaders(rawBody.opsForwardHeaders);
      const steerAuth = normalizeRuntimeAuth(rawBody.runtimeAuth);
      const body = stripSecretTurnFields(rawBody);
      const canvasId = String(body.canvasId || '').trim();
      const message = String(body.message || '').trim();
      const sessionId = String(body.sessionId || '').trim();
      if (!canvasId || !sessionId || (!message && !body.attachments?.length) || message.length > 16000) {
        respond(res, 400, { code: 400, reason: 'invalid_request' }); return true;
      }
      const activeSteerCtx = getRequestContext() || {};
      const mergedSteerOps = { ...(activeSteerCtx.opsForwardHeaders || {}), ...steerOpsHeaders };
      const liveBeforeSteer = durable.liveEntry?.(canvasId);
      const effectiveSteerAuth = mergeRuntimeAuth(liveBeforeSteer?.runtimeAuth, steerAuth);
      await runWithMergedContext({ ...(effectiveSteerAuth ? { runtimeAuth: effectiveSteerAuth } : {}), opsForwardHeaders: steerOpsHeaders }, async () => {
        const state = await durable.busyState(canvasId);
        const entry = state.entry;
        if (!entry || entry.sessionId !== sessionId) {
          respond(res, 409, { code: 409, reason: 'session_not_current' }); return;
        }
        if (!state.runningForSteer) {
          respond(res, 409, { code: 409, reason: 'session_not_running' }); return;
        }
        attachEntryEphemeralContext(entry, { tenantKey, runtimeAuth: steerAuth, opsForwardHeaders: mergedSteerOps });
        let pending = null;
        try {
          pending = durable.beginPendingInput(entry);
          const contentBody = prepareUserMessageBody(body, dataDir);
          const content = appendExternalReferencesToContent(
            await attachmentContent(contentBody, entry.turn.turnId, ops.opsRequest),
            body.references,
          );
          await durable.supplement(entry, { requestId: body.requestId || crypto.randomUUID(), content, input: body });
          pending.resolve();
          respond(res, 202, { accepted: true });
        } catch (error) {
          if (error?.reason === 'session_not_running') {
            pending?.cancel();
          } else {
            pending?.reject(error);
          }
          throw error;
        }
      });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/mcp-servers') {
      const extHost = getExtensionHost(tenantKey);
      respond(res, 200, { servers: extHost.mcpController.getStatus() });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/mcp-servers/reload') {
      const extHost = getExtensionHost(tenantKey);
      const reloaded = await extHost.mcpController.reload();
      await extHost.queueExtensionReload().catch(() => {});
      respond(res, 200, { ok: true, servers: reloaded.servers });
      return true;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/mcp-servers/') && url.pathname.endsWith('/test')) {
      const extHost = getExtensionHost(tenantKey);
      const body = await readJsonBody(req);
      const result = await extHost.mcpController.testServer(body?.server);
      respond(res, 200, result);
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/session-config') {
      const body = await readJsonBody(req);
      const canvasId = String(body.canvasId || '').trim();
      const sessionId = String(body.sessionId || '').trim();
      const thinkingLevel = String(body.thinkingLevel || '').trim().toLowerCase();
      if (!canvasId || !thinkingLevel) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      const result = await durable.configureSession(canvasId, { sessionId, thinkingLevel });
      respond(res, 200, result);
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/compact') {
      const body = await readJsonBody(req);
      const compactAuth = normalizeRuntimeAuth(body.runtimeAuth);
      const compactOpsHeaders = normalizeOpsForwardHeaders(body.opsForwardHeaders);
      const canvasId = String(body.canvasId || '').trim();
      const sessionId = String(body.sessionId || '').trim();
      const instructions = typeof body.instructions === 'string' ? body.instructions.slice(0, 4000) : '';
      if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return true; }
      const activeCompactCtx = getRequestContext() || {};
      const mergedCompactOps = { ...(activeCompactCtx.opsForwardHeaders || {}), ...compactOpsHeaders };
      await runWithMergedContext({ ...(compactAuth ? { runtimeAuth: compactAuth } : {}), opsForwardHeaders: compactOpsHeaders }, async () => {
        const reason = getProviderReason(compactAuth);
        if (reason) { respond(res, 503, { code: 503, reason }); return; }
        const entry = await durable.ensureSession(canvasId, sessionId, { handoffLegacy: false });
        attachEntryEphemeralContext(entry, { tenantKey, runtimeAuth: compactAuth, opsForwardHeaders: mergedCompactOps });
        const result = await durable.compactSession(canvasId, { sessionId: entry.sessionId, instructions });
        respond(res, 200, result);
      });
      return true;
    }
    return false;
  };
}
