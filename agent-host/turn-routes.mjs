// Durable 回合命令、只读观测流与权威历史查询路由：
// 提交（POST /turns）与观测（GET /turns/stream）彻底分离，POST /chat 复用同一实现以兼容旧调用方。
import {
  isCorruptSessionArtifactError,
  isDurableSessionId,
  publicDurableTurn,
  TRANSIENT_UNRESUMABLE_REASONS,
} from './durable-session-owner.mjs';
import { attachParkedStreamHeartbeat, readTakeoverState } from './durable-signals.mjs';
import { projectTakeoverFromDoc } from './durable-takeover.mjs';
import {
  toolCallCapabilityContext,
  turnContextPrefix,
} from './canvas-turn.mjs';
import { attachmentContent, mediaCapabilityContext } from './media-content.mjs';
import { prepareUserMessageBody } from './personalization.mjs';
import { MAX_TURN_BODY_BYTES, readJsonBody, respond, sendLine } from './http-utils.mjs';
import { headerLocale, resolveLocale } from './locale.mjs';
import {
  attachEntryEphemeralContext,
  getRequestContext,
  normalizeOpsForwardHeaders,
  normalizeRuntimeAuth,
  runWithMergedContext,
  stripSecretTurnFields,
} from './multitenant-context.mjs';

export function createTurnRouteHandlers({
  durable,
  ops,
  turnQueue = null,
  currentId,
  liveEntry,
  followDurable,
  waitForDurableProjection,
  ensureDescriptorsLoaded,
  syncExtensionsIfChanged,
  getProviderReason,
  modelApi,
  modelId,
  inputModalities = [],
  parkedHeartbeatMs,
  personalizationDataDir = '',
}) {
  function sendQueuedTurnEnd(record, { cancelled = false, error = null, errorReason = null } = {}) {
    const payload = {
      type: 'turn_end',
      turnId: record.turnId,
      requestId: record.requestId,
      sessionId: record.sessionId,
      reply: '',
      toolCalls: [],
      change: null,
      proposals: [],
      scriptProposals: [],
      error,
      errorReason,
      cancelled,
    };
    for (const listener of record.listeners) {
      try { listener(payload); } catch { /* ignore broken listener */ }
    }
    record.listeners.clear();
  }

  async function completeTurnBestEffort(turnId, capturedCtx) {
    await runWithMergedContext(capturedCtx, () =>
      ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(turnId)}/complete`, {}),
    ).catch(() => {});
  }

  function transferQueuedListenersToEntry(record, entry) {
    if (!entry.listeners) entry.listeners = new Set();
    record.promotedEntry = entry;
    for (const listener of record.listeners) {
      entry.listeners.add(listener);
    }
    for (const onPromote of record.onPromoteListeners) {
      try { onPromote(entry); } catch { /* ignore */ }
    }
    record.onPromoteListeners.clear();
    record.listeners.clear();
    record.markSubmitted?.();
  }

  async function sendTerminalTurnEnd(res, entry, turnId, resolved) {
    const finalRecord = resolved
      || (await durable.historyOf(entry, { includeContext: false }).catch(() => null))?.turns?.find((turn) => turn.turnId === turnId)
      || null;
    if (!res.destroyed && !res.writableEnded) {
      if (finalRecord) {
        sendLine(res, { ...publicDurableTurn(finalRecord), type: 'turn_end', persistence: entry.persistence, sessionId: entry.sessionId });
      } else {
        sendLine(res, { type: 'observer_error', reason: 'turn_not_found' });
      }
      res.end();
    }
  }

  async function streamQueuedTurnObservation(res, record) {
    if (record.promotedEntry) {
      return streamTurnObservation(res, record.promotedEntry, record.turnId, record.promotedEntry.running || record.settledPromise);
    }
    res.durableTurn = true;
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    sendLine(res, { type: 'session', sessionId: record.sessionId, turnId: record.turnId });
    const listener = (payload) => { if (!res.destroyed && !res.writableEnded) sendLine(res, payload); };
    let promotedEntry = null;
    let detachEntryHeartbeat = null;
    let queueHeartbeat = setInterval(() => {
      if (res.destroyed || res.writableEnded || promotedEntry) return;
      sendLine(res, {
        type: 'heartbeat',
        queued: true,
        sessionId: record.sessionId,
        turnId: record.turnId,
        lifecycle: record.lifecycle,
        at: Date.now(),
      });
    }, parkedHeartbeatMs);
    queueHeartbeat.unref?.();
    const stopQueueHeartbeat = () => {
      if (queueHeartbeat) { clearInterval(queueHeartbeat); queueHeartbeat = null; }
    };
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      stopQueueHeartbeat();
      detachEntryHeartbeat?.();
      record.listeners.delete(listener);
      record.onPromoteListeners.delete(onPromote);
      promotedEntry?.listeners?.delete(listener);
    };
    const onPromote = (entry) => {
      promotedEntry = entry;
      stopQueueHeartbeat();
      detachEntryHeartbeat = attachParkedStreamHeartbeat(res, entry, {
        turnId: record.turnId,
        intervalMs: parkedHeartbeatMs,
        listener,
      });
    };
    if (record.terminalSent) {
      stopQueueHeartbeat();
      sendLine(res, { type: 'observer_error', reason: 'interrupted' });
      res.end();
      return;
    }
    record.listeners.add(listener);
    record.onPromoteListeners.add(onPromote);
    if (record.lifecycle) listener(record.lifecycle);
    res.once('close', cleanup);
    try {
      const resolved = await record.settledPromise;
      if (!res.destroyed && !res.writableEnded) {
        if (promotedEntry && !record.terminalSent) {
          await sendTerminalTurnEnd(res, promotedEntry, record.turnId, resolved);
        } else {
          res.end();
        }
      }
    } catch {
      if (!res.destroyed && !res.writableEnded) {
        sendLine(res, { type: 'observer_error', reason: 'interrupted' });
        res.end();
      }
    } finally {
      cleanup();
    }
  }

  async function admitTurnRequest(req) {
    req._turnAdmissionPending = true;
    req._turnActiveCommitted = false;
    const rawBody = await readJsonBody(req, MAX_TURN_BODY_BYTES);
    const runtimeAuth = normalizeRuntimeAuth(rawBody.runtimeAuth);
    const opsForwardHeaders = normalizeOpsForwardHeaders(rawBody.opsForwardHeaders);
    const body = stripSecretTurnFields(rawBody);
    const activeCtx = getRequestContext() || {};
    const mergedOpsHeaders = { ...(activeCtx.opsForwardHeaders || {}), ...opsForwardHeaders };
    return runWithMergedContext({
      ...(runtimeAuth ? { runtimeAuth } : {}),
      opsForwardHeaders: opsForwardHeaders,
    }, async () => {
      const canvasId = String(body.canvasId || '').trim();
      const userText = String(body.message || '').trim();
      const turnId = String(body.turnId || '').trim();
      const revisionBefore = Number(body.revisionBefore || 0);
      const requestedSessionId = String(body.sessionId || '').trim();
      if (!canvasId || (!userText && !body.attachments?.length) || !turnId) {
        throw Object.assign(new Error('invalid_request'), { reason: 'invalid_request', status: 400 });
      }
      const providerReason = getProviderReason(runtimeAuth);
      if (providerReason) {
        throw Object.assign(new Error(providerReason), { reason: providerReason, status: 503 });
      }
      const requestId = body.requestId || turnId;
      // 权限只由 Go 回合记录决定：宿主和模型都不能自报。
      const authority = await ops.opsRequest('GET', `/assistant/runtime/turns/${encodeURIComponent(turnId)}`);
      if (authority.canvasId !== canvasId || authority.open === false) {
        throw Object.assign(new Error('turn_not_open'), { reason: 'turn_not_open' });
      }
      body.permissionMode = authority.permissionMode || 'canvas';
      body.webMode = authority.webMode === true;
      await ensureDescriptorsLoaded().catch((error) => {
        console.error(`agent-host: 回合前能力发现重试失败：${error?.message || error}`);
      });
      await syncExtensionsIfChanged();
      const entry = await durable.ensureSession(canvasId, requestedSessionId);
      const activeApi = runtimeAuth?.modelApi || modelApi;
      const activeModelId = runtimeAuth?.modelId || modelId;
      const activeModalities = runtimeAuth?.inputModalities?.length ? runtimeAuth.inputModalities : inputModalities;
      const turnLocale = resolveLocale(entry.sessionLocale, body.locale, headerLocale(mergedOpsHeaders));
      body.locale = turnLocale;
      const forwardOpsHeaders = { ...mergedOpsHeaders, 'X-BeefTV-Locale': turnLocale };
      attachEntryEphemeralContext(entry, {
        tenantKey: activeCtx.tenantKey || '',
        runtimeAuth,
        opsForwardHeaders: forwardOpsHeaders,
      });
      const contentBody = prepareUserMessageBody(body, personalizationDataDir);
      const content = await attachmentContent(contentBody, turnId, ops.opsRequest);
      content[0].text = `${turnContextPrefix({ ...body, locale: turnLocale })}\n${mediaCapabilityContext({ api: activeApi, modelId: activeModelId, inputModalities: activeModalities, locale: turnLocale })}\n${toolCallCapabilityContext({ api: activeApi, modelId: activeModelId, locale: turnLocale })}\n${content[0].text}`;
      const tenantKey = String(activeCtx.tenantKey || '').trim();
      const submitPayload = { ...body, locale: turnLocale, content, userText, revisionBefore, requestId };
      const capturedCtx = {
        ...(tenantKey ? { tenantKey } : {}),
        ...(runtimeAuth ? { runtimeAuth } : {}),
        opsForwardHeaders: forwardOpsHeaders,
      };
      const existingQueued = turnQueue?.enabled
        ? turnQueue.findQueuedByTurn(canvasId, turnId, requestId, tenantKey)
        : null;
      if (existingQueued) {
        req._turnActiveCommitted = true;
        return {
          queued: true,
          queuedRecord: existingQueued,
          queue: existingQueued.queue,
          canvasId,
          entry,
          turnId: existingQueued.turnId,
          requestId: existingQueued.requestId,
        };
      }
      const docState = turnQueue?.enabled
        ? await durable.historyOf(entry, { includeContext: false }).catch(() => null)
        : null;
      const isAlreadyKnown = Boolean(
        docState?.active?.requestId === requestId
        || (docState?.turns || []).some((t) => t?.requestId === requestId),
      );
      if (turnQueue?.enabled && !isAlreadyKnown) {
        const liveBusy = await durable.busyState(canvasId);
        if (liveBusy?.busy && liveBusy.entry?.input?.requestId !== requestId) {
          throw Object.assign(new Error('session_busy'), { status: 409, reason: 'session_busy' });
        }
        const otherQueued = turnQueue.findQueuedForCanvas(canvasId, '', tenantKey);
        if (otherQueued && otherQueued.requestId !== requestId) {
          throw Object.assign(new Error('session_busy'), { status: 409, reason: 'session_busy' });
        }
      }
      const bindSubmission = (sub, slot, onBound) => {
        if (slot) entry.queueSlotKey = slot;
        const promise = followDurable(entry, sub);
        onBound?.();
        return promise;
      };
      let slotKey = '';
      if (turnQueue?.enabled && !isAlreadyKnown) {
        const admission = await turnQueue.admit(
          {
            tenantKey,
            canvasId,
            sessionId: entry.sessionId,
            turnId,
            requestId,
            userText,
            selectedNodeIds: Array.isArray(body.selectedNodeIds) ? body.selectedNodeIds : [],
            permissionMode: body.permissionMode,
          },
          {
            runPromoted: async (record) => {
              let submitted = false;
              let runPromise = null;
              const onPromotedSubmission = (sub) => {
                submitted = true;
                runPromise = bindSubmission(sub, record.slotKey, () => transferQueuedListenersToEntry(record, entry));
              };
              try {
                await runWithMergedContext(capturedCtx, async () => {
                  attachEntryEphemeralContext(entry, capturedCtx);
                  const sub = await durable.submit(entry, submitPayload, { onSubmitted: onPromotedSubmission });
                  if (sub && !submitted) onPromotedSubmission(sub);
                });
                if (runPromise) {
                  return await runPromise;
                } else if (!submitted) {
                  await turnQueue.release(record.slotKey);
                  const finished = (await durable.historyOf(entry, { includeContext: false }).catch(() => null))?.turns?.find((t) => t?.requestId === requestId) || null;
                  if (finished) {
                    const payload = { ...publicDurableTurn(finished), type: 'turn_end', persistence: entry.persistence, sessionId: entry.sessionId };
                    for (const l of record.listeners) { try { l(payload); } catch {} }
                    record.listeners.clear();
                  } else {
                    sendQueuedTurnEnd(record, { error: 'turn_not_found', errorReason: 'turn_not_found' });
                  }
                  record.terminalSent = true;
                }
              } catch (error) {
                if (!submitted) {
                  await turnQueue.release(record.slotKey);
                  await completeTurnBestEffort(record.turnId, capturedCtx);
                  const reason = error?.reason || 'internal_error';
                  sendQueuedTurnEnd(record, { error: reason, errorReason: reason });
                  record.terminalSent = true;
                }
              }
            },
            onCancel: async (record) => {
              await completeTurnBestEffort(record.turnId, capturedCtx);
              sendQueuedTurnEnd(record, { cancelled: true });
            },
            onTimeout: async (record, reason) => {
              await completeTurnBestEffort(record.turnId, capturedCtx);
              sendQueuedTurnEnd(record, {
                error: reason === 'turn_interrupted' ? '上一轮已中断' : '排队等待时间过长，本次发送未开始，请重新发送。',
                errorReason: reason,
                cancelled: false,
              });
            },
          },
        );
        if (admission.status === 'queued') {
          req._turnActiveCommitted = true;
          return {
            queued: true,
            queuedRecord: admission.record,
            queue: admission.queue,
            canvasId,
            entry,
            turnId,
            requestId,
          };
        }
        slotKey = admission.slotKey || '';
      }
      let result = null;
      let submission = null;
      const onDirectSubmission = (sub) => {
        req._turnActiveCommitted = true;
        result = bindSubmission(sub, slotKey);
      };
      try {
        submission = await durable.submit(
          entry,
          submitPayload,
          {
            onActiveCommitted: () => { req._turnActiveCommitted = true; },
            onSubmitted: onDirectSubmission,
          },
        );
      } catch (error) {
        if (slotKey && !result) {
          if (entry.queueSlotKey === slotKey) entry.queueSlotKey = null;
          await turnQueue.release(slotKey);
        }
        throw error;
      }
      req._turnActiveCommitted = true;
      if (submission && !result) onDirectSubmission(submission);
      if (slotKey && !result) {
        if (entry.queueSlotKey === slotKey) entry.queueSlotKey = null;
        await turnQueue.release(slotKey);
      }
      return { queued: false, canvasId, entry, turnId, requestId, submission, result };
    });
  }

  async function streamTurnObservation(res, entry, turnId, resultPromise) {
    res.durableTurn = true;
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    sendLine(res, { type: 'session', sessionId: entry.sessionId, turnId });
    const listener = (payload) => { if (!res.destroyed && !res.writableEnded) sendLine(res, payload); };
    entry.listeners.add(listener);
    if (entry.turnProjection?.initialized) listener({ type: 'text_snapshot', text: entry.turnProjection.text });
    if (entry.turnProjection?.reasoning?.length) listener({ type: 'reasoning_snapshot', segments: entry.turnProjection.reasoning });
    listener({ type: 'plan', plan: entry.livePlan });
    if (entry.liveToolPreviews?.length) listener({ type: 'tool_previews', items: entry.liveToolPreviews });
    if (entry.lifecycle) listener(entry.lifecycle);
    for (const parked of entry.parkedTools || []) {
      listener({ type: 'tool_parked', ...parked });
    }
    if (Array.isArray(entry.pendingApprovals)) {
      listener({ type: 'pending_approvals', pendingApprovals: entry.pendingApprovals });
    }
    if (Array.isArray(entry.pendingDecisionCards)) {
      listener({ type: 'pending_decision_cards', pendingDecisionCards: entry.pendingDecisionCards });
    }
    if (entry.pendingTakeover) {
      listener({ type: 'takeover_state', takeover: entry.pendingTakeover });
    }
    const detach = attachParkedStreamHeartbeat(res, entry, { turnId, intervalMs: parkedHeartbeatMs, listener });
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      detach();
      entry.listeners.delete(listener);
    };
    res.once('close', cleanup);
    try {
      const resolved = await resultPromise;
      await sendTerminalTurnEnd(res, entry, turnId, resolved);
    } catch {
      if (!res.destroyed && !res.writableEnded) {
        sendLine(res, { type: 'observer_error', reason: 'interrupted' });
        res.end();
      }
    } finally {
      cleanup();
    }
  }

  async function handleHistoryRoute(url, res) {
    const canvasId = String(url.searchParams.get('canvasId') || '').trim();
    const requested = String(url.searchParams.get('sessionId') || '').trim();
    const requestedRequestId = String(url.searchParams.get('requestId') || '').trim();
    if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return; }
    const attachRequestStatus = async (entry, value) => {
      if (!requestedRequestId) return value;
      if (value.active?.requestId === requestedRequestId) {
        value.requestStatus = 'running';
        return value;
      }
      if ((value.turns || []).some((turn) => turn?.requestId === requestedRequestId)) {
        value.requestStatus = 'settled';
        return value;
      }
      if (turnQueue?.enabled && turnQueue.findQueuedByTurn(canvasId, '', requestedRequestId, String(getRequestContext()?.tenantKey || '').trim())) {
        value.requestStatus = 'running';
        return value;
      }
      value.requestStatus = entry ? await durable.lookupRequestStatus(entry, requestedRequestId) : 'unknown';
      return value;
    };
    const readDurableHistoryEntry = async (entry, { isMounted = true } = {}) => {
      if (isMounted && !entry.running && !entry.runtimeAuth) {
        const reqCtx = getRequestContext();
        if (reqCtx?.runtimeAuth || (reqCtx?.opsForwardHeaders && Object.keys(reqCtx.opsForwardHeaders).length > 0)) {
          attachEntryEphemeralContext(entry, {
            tenantKey: reqCtx.tenantKey || '',
            runtimeAuth: reqCtx.runtimeAuth || null,
            ...(reqCtx.opsForwardHeaders && Object.keys(reqCtx.opsForwardHeaders).length > 0
              ? { opsForwardHeaders: reqCtx.opsForwardHeaders }
              : {}),
          });
        }
      }
      const recovery = isMounted
        ? await durable.recoverForRead(entry)
        : await durable.inspectReadOnlyEntry(entry);
      if (isMounted && recovery.submission) {
        followDurable(entry, recovery.submission);
        await waitForDurableProjection(entry);
      } else if (isMounted && entry.waiters > 0) {
        await waitForDurableProjection(entry);
      }
      const value = await durable.historyOf(entry);
      if (recovery.unresumableTurn && value.active?.requestId === recovery.unresumableTurn.requestId) {
        const isTransient = Boolean(recovery.unresumableReason && TRANSIENT_UNRESUMABLE_REASONS.has(recovery.unresumableReason));
        const isParked = Boolean(
          value.active?.parked
          || (Array.isArray(value.active?.parkedTools) && value.active.parkedTools.length > 0)
          || (isMounted && Array.isArray(entry.parkedTools) && entry.parkedTools.length > 0),
        );
        if (isTransient && isParked) {
          value.pausedTurnReason = recovery.unresumableReason;
          value.active.pausedTurnReason = recovery.unresumableReason;
        } else {
          value.turns = [...value.turns, recovery.unresumableTurn];
          value.active = null;
          if (isTransient) {
            value.pausedTurnReason = recovery.unresumableReason;
          }
        }
      }
      const ownsProjection = Boolean(isMounted && value.active && entry.turnProjectionTurnId && value.active.turnId === entry.turnProjectionTurnId);
      if (ownsProjection && entry.lifecycle) value.active.lifecycle = entry.lifecycle;
      if (ownsProjection && entry.parkedTools?.length > 0 && !value.active.parkedTools?.length) {
        value.active.parked = true;
        value.active.parkedTools = [...entry.parkedTools];
      }
      if (ownsProjection && entry.turnProjection?.initialized) value.active.streamed = entry.turnProjection.text;
      if (ownsProjection && entry.turnProjection?.initialized) value.active.reasoning = entry.turnProjection.reasoning;
      if (ownsProjection && entry.liveToolPreviews?.length > 0 && !value.active.toolPreviews?.length) {
        value.active.toolPreviews = entry.liveToolPreviews;
      }
      if (value.active) {
        const takeover = entry.pendingTakeover || projectTakeoverFromDoc(await readTakeoverState(entry).catch(() => null), entry);
        if (takeover) {
          value.pendingTakeover = takeover;
          value.active.pendingTakeover = takeover;
        }
        if (Array.isArray(entry.pendingDecisionCards) && entry.pendingDecisionCards.length > 0) {
          value.pendingDecisionCards = [...entry.pendingDecisionCards];
          value.active.pendingDecisionCards = [...entry.pendingDecisionCards];
        }
      }
      if (turnQueue?.enabled) {
        const tenantKey = String(getRequestContext()?.tenantKey || '').trim();
        const matchingQueued = requestedRequestId
          ? turnQueue.findQueuedByTurn(canvasId, '', requestedRequestId, tenantKey)
          : null;
        const q = matchingQueued || (!value.active ? turnQueue.findQueuedForCanvas(canvasId, entry.sessionId, tenantKey) : null);
        if (q) {
          value.active = {
            turnId: q.turnId,
            requestId: q.requestId,
            userText: q.userText,
            selectedNodeIds: q.selectedNodeIds,
            permissionMode: q.permissionMode,
            createdAt: q.createdAt,
            status: 'running',
            lifecycle: q.lifecycle,
          };
        }
      }
      return attachRequestStatus(entry, value);
    };
    const readMountedDurableHistory = async (targetSessionId, preloadedEntry = null) => {
      const live = preloadedEntry || liveEntry(canvasId);
      const entry = live?.sessionId === targetSessionId
        ? live
        : await durable.activateSession(canvasId, targetSessionId, { publishPointer: false });
      return readDurableHistoryEntry(entry, { isMounted: true });
    };
    if (requested) {
      if (isDurableSessionId(requested)) {
        const ptr = await currentId(canvasId);
        if (requested !== ptr && liveEntry(canvasId)?.sessionId !== requested) {
          respond(res, 200, await durable.withSession(canvasId, requested, (entry, isMounted) => readDurableHistoryEntry(entry, { isMounted })));
          return;
        }
        respond(res, 200, await readMountedDurableHistory(requested)); return;
      }
      respond(res, 404, { code: 404, reason: 'session_not_found' });
      return;
    } else {
      const pointerAtRead = await currentId(canvasId);
      let skipSessionId = '';
      if (pointerAtRead && isDurableSessionId(pointerAtRead)) {
        try {
          respond(res, 200, await readMountedDurableHistory(pointerAtRead)); return;
        } catch (error) {
          if (!isCorruptSessionArtifactError(error) && error?.reason !== 'session_not_found') throw error;
          skipSessionId = pointerAtRead;
        }
      }
      const resolved = await durable.resolveCurrentSession(canvasId, { persist: false, activateDurable: false, skipSessionId });
      if (!resolved.sessionId || resolved.kind !== 'durable') {
        respond(res, 200, { sessionId: null, turns: [], ...(requestedRequestId ? { requestStatus: 'not_found' } : {}) });
        return;
      }
      respond(res, 200, await readMountedDurableHistory(resolved.sessionId, resolved.entry));
      return;
    }
  }

  async function handleTurnsRoute(req, res) {
    const admitted = await admitTurnRequest(req);
    const { canvasId, entry, turnId, requestId, submission } = admitted;
    if (admitted.queued) {
      respond(res, 200, {
        admitted: true,
        sessionId: entry.sessionId,
        turnId,
        requestId,
        status: 'queued',
        queue: admitted.queue,
      });
      return;
    }
    const settledRecord = (await durable.historyOf(entry, { includeContext: false }).catch(() => null))?.turns?.find((turn) => turn.requestId === requestId) || null;
    if (!submission || settledRecord) {
      const record = settledRecord || (await durable.history(canvasId, entry.sessionId)).turns.find((turn) => turn.requestId === requestId) || null;
      respond(res, 200, {
        admitted: true,
        sessionId: entry.sessionId,
        turnId: record?.turnId || turnId,
        requestId,
        status: 'settled',
        record: record ? { ...publicDurableTurn(record), persistence: entry.persistence, sessionId: entry.sessionId } : null,
      });
      return;
    }
    respond(res, 200, {
      admitted: true,
      sessionId: entry.sessionId,
      turnId,
      requestId,
      submissionId: submission.id ?? null,
      status: 'running',
    });
  }

  async function handleTurnStreamRoute(url, res) {
    const canvasId = String(url.searchParams.get('canvasId') || '').trim();
    const requestedSessionId = String(url.searchParams.get('sessionId') || '').trim();
    const turnId = String(url.searchParams.get('turnId') || '').trim();
    const requestId = String(url.searchParams.get('requestId') || '').trim();
    if (!canvasId || (!turnId && !requestId)) {
      respond(res, 400, { code: 400, reason: 'invalid_request' });
      return;
    }
    if (turnQueue?.enabled) {
      const tenantKey = String(getRequestContext()?.tenantKey || '').trim();
      const queuedRec = turnQueue.findQueuedByTurn(canvasId, turnId, requestId, tenantKey);
      if (queuedRec) {
        await streamQueuedTurnObservation(res, queuedRec);
        return;
      }
    }
    const checkRemoteLiveQueued = async () => {
      if (!turnQueue?.enabled || typeof turnQueue.hasRemoteLiveQueued !== 'function') return false;
      return turnQueue.hasRemoteLiveQueued({
        tenantKey: String(getRequestContext()?.tenantKey || '').trim(),
        canvasId,
        turnId,
        requestId,
      }).catch(() => false);
    };
    const targetSessionId = requestedSessionId || (await currentId(canvasId)) || '';
    const hasTarget = targetSessionId && isDurableSessionId(targetSessionId) && (durable.hasSessionAsync ? await durable.hasSessionAsync(canvasId, targetSessionId) : durable.hasSession(canvasId, targetSessionId));
    if (!hasTarget) {
      if (await checkRemoteLiveQueued()) {
        respond(res, 503, { code: 503, reason: 'queued_on_other_host' });
        return;
      }
      respond(res, 404, { code: 404, reason: 'turn_not_found' });
      return;
    }
    const live = liveEntry(canvasId);
    const entry = live?.sessionId === targetSessionId
      ? live
      : await durable.activateSession(canvasId, targetSessionId, { publishPointer: false });
    if (!entry.running && !entry.runtimeAuth) {
      const reqCtx = getRequestContext();
      if (reqCtx?.runtimeAuth || (reqCtx?.opsForwardHeaders && Object.keys(reqCtx.opsForwardHeaders).length > 0)) {
        attachEntryEphemeralContext(entry, {
          tenantKey: reqCtx.tenantKey || '',
          runtimeAuth: reqCtx.runtimeAuth || null,
          ...(reqCtx.opsForwardHeaders && Object.keys(reqCtx.opsForwardHeaders).length > 0
            ? { opsForwardHeaders: reqCtx.opsForwardHeaders }
            : {}),
        });
      }
    }
    const recovery = await durable.recoverForRead(entry);
    if (recovery.submission) followDurable(entry, recovery.submission);
    const snapshot = await durable.historyOf(entry, { includeContext: false });
    if (recovery.unresumableReason && TRANSIENT_UNRESUMABLE_REASONS.has(recovery.unresumableReason)) {
      const matchesTransient = Boolean(
        recovery.unresumableTurn
        && ((turnId && recovery.unresumableTurn.turnId === turnId) || (requestId && recovery.unresumableTurn.requestId === requestId)),
      );
      if (matchesTransient || (snapshot.active && ((turnId && snapshot.active.turnId === turnId) || (requestId && snapshot.active.requestId === requestId)))) {
        respond(res, 503, { code: 503, reason: recovery.unresumableReason });
        return;
      }
    }
    const settled = (snapshot.turns || []).find((turn) => (turnId && turn.turnId === turnId) || (requestId && turn.requestId === requestId))
      || (recovery.unresumableTurn && ((turnId && recovery.unresumableTurn.turnId === turnId) || (requestId && recovery.unresumableTurn.requestId === requestId)) ? recovery.unresumableTurn : null);
    if (settled) {
      res.durableTurn = true;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      sendLine(res, { type: 'session', sessionId: entry.sessionId, turnId: settled.turnId || turnId });
      sendLine(res, { ...publicDurableTurn(settled), type: 'turn_end', persistence: entry.persistence, sessionId: entry.sessionId });
      res.end();
      return;
    }
    const active = snapshot.active;
    const matchesActive = Boolean(active && ((turnId && active.turnId === turnId) || (requestId && active.requestId === requestId)));
    if (!matchesActive || !entry.running) {
      if (await checkRemoteLiveQueued()) {
        respond(res, 503, { code: 503, reason: 'queued_on_other_host' });
        return;
      }
      respond(res, 404, { code: 404, reason: 'turn_not_found' });
      return;
    }
    await streamTurnObservation(res, entry, active.turnId || turnId, entry.running);
  }

  async function handleChatRoute(req, res) {
    const admitted = await admitTurnRequest(req);
    if (admitted.queued) {
      if (admitted.queuedRecord) {
        await streamQueuedTurnObservation(res, admitted.queuedRecord);
      } else {
        respond(res, 200, { admitted: true, sessionId: admitted.entry.sessionId, turnId: admitted.turnId, requestId: admitted.requestId, status: 'queued', queue: admitted.queue });
      }
      return;
    }
    const { canvasId, entry, turnId, requestId, submission, result } = admitted;
    if (!submission) {
      res.durableTurn = true;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      sendLine(res, { type: 'session', sessionId: entry.sessionId, turnId });
      const record = (await durable.history(canvasId, entry.sessionId)).turns.find((turn) => turn.requestId === requestId) || null;
      if (record) {
        sendLine(res, { ...publicDurableTurn(record), type: 'turn_end', persistence: entry.persistence, sessionId: entry.sessionId });
      } else {
        sendLine(res, { type: 'observer_error', reason: 'turn_not_found' });
      }
      res.end();
      return;
    }
    await streamTurnObservation(res, entry, turnId, result);
  }

  return {
    handleHistoryRoute,
    handleTurnsRoute,
    handleTurnStreamRoute,
    handleChatRoute,
  };
}
