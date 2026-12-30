// 画布实时接管（Take over / Hand back）扩展与路由：
// 1. 用户在助手运行期间点击「我来接管」或直接编辑助手本轮节点时，在下一工具调用边界（beforeTool）
//    复用 Pi Durable 原生 defineSignal + sleep 原地休眠（0 Token、不杀回合、重启不丢现场）；
// 2. 支持并行多工具调用同时休眠与广播唤醒：每个被挂起的工具记录独立 memo，并在唤醒后统一执行防覆盖判定，
//    绝不因第一个工具清空 active 而放行第二个并行工具覆盖用户手改；
// 3. 在写入 parked / 进入 sleep 前用原子 commit 二次核对 TakeoverStateDoc，消除 handback 竞态挂死窗口。
import crypto from 'node:crypto';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { LiveDoc, ToolTask, defineExtension, hook } from '@earendil-works/pi-durable';
import {
  TakeoverStateDoc,
  USER_TAKEOVER_RESUMED_SIGNAL,
  UserTakeoverResumed,
  clearTakeoverState,
  mutateTakeoverState,
  readTakeoverState,
} from './durable-signals.mjs';
import { readJsonBody, respond } from './http-utils.mjs';
import {
  attachEntryEphemeralContext,
  getRequestContext,
  mergeRuntimeAuth,
  normalizeOpsForwardHeaders,
  normalizeRuntimeAuth,
  runWithMergedContext,
} from './multitenant-context.mjs';

const CTX = BACKGROUND_CONTEXT;
export const DEFAULT_TAKEOVER_SLEEP_MS = 24 * 60 * 60 * 1000;

function broadcastTakeoverEvent(entry, payload) {
  if (!entry?.listeners) return;
  for (const listener of entry.listeners) {
    try { listener(payload); } catch { /* ignore broken listener */ }
  }
}

export function buildTakeoverResumeBlockMessage(payload, call) {
  const diff = String(payload?.diffSummary || '').trim();
  const note = String(payload?.userNote || '').trim();
  const lines = [
    `用户在接管画布期间已完成手动调整，为避免覆盖用户的改动，已跳过接管前待执行的 ${call?.name || '工具调用'}。`,
  ];
  if (diff) lines.push(`画布改动摘要：${diff}`);
  if (note) lines.push(`用户交还附言：${note}`);
  lines.push('请先用 1 句简短大白话向用户确认你看到了上述改动（及附言），必要时先核对最新画布状态，再顺着用户的改动继续完成剩余步骤。');
  return lines.join('\n');
}

export function buildTakeoverSteerMessage(payload) {
  const diff = String(payload?.diffSummary || '').trim();
  const note = String(payload?.userNote || '').trim();
  const lines = ['[画布接管已交还] 用户刚才短暂接管了画布并已交还给你。'];
  if (diff) lines.push(`画布改动摘要：${diff}`);
  if (note) lines.push(`用户交还附言：${note}`);
  lines.push('请先用 1 句简短大白话向用户确认你看到了上述改动（及附言），再基于最新画布继续。');
  return lines.join('\n');
}

function decideFromTakeoverPayload(payload, call) {
  if (!payload || typeof payload !== 'object') return undefined;
  if (payload.action === 'cancel') {
    return { block: '用户已结束接管并取消当前步骤。' };
  }
  const canvasChanged = payload.canvasChanged === true;
  const userNote = String(payload.userNote || '').trim();
  if (canvasChanged || userNote) {
    return { block: buildTakeoverResumeBlockMessage(payload, call) };
  }
  return undefined;
}

async function publishTakeoverSlot(runtime, takeoverMeta, context) {
  if (typeof runtime?.commit !== 'function') return;
  try {
    await runtime.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, runtime.conversationId);
      const allSlots = [...(live?.tools || []), ...(live?.nestedTools || [])];
      const slot = allSlots.find((item) => item?.taskId === runtime.taskId);
      if (slot) {
        slot.details = {
          ...(slot.details && typeof slot.details === 'object' ? slot.details : {}),
          beeftvTakeover: takeoverMeta,
        };
      }
      return undefined;
    }, context);
  } catch {
    // Non-fatal: TakeoverStateDoc remains authoritative across reconnects.
  }
}

async function clearTakeoverSlot(runtime, context) {
  if (typeof runtime?.commit !== 'function') return;
  try {
    await runtime.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, runtime.conversationId);
      const allSlots = [...(live?.tools || []), ...(live?.nestedTools || [])];
      const slot = allSlots.find((item) => item?.taskId === runtime.taskId);
      if (slot?.details?.beeftvTakeover) {
        const nextDetails = { ...slot.details };
        delete nextDetails.beeftvTakeover;
        slot.details = nextDetails;
      }
      return undefined;
    }, context);
  } catch {
    // Non-fatal.
  }
}

export function projectTakeoverFromDoc(doc, entry) {
  if (!doc || !doc.active || !doc.takeoverId) return null;
  return {
    takeoverId: String(doc.takeoverId),
    canvasId: String(entry?.canvasId || ''),
    sessionId: String(entry?.sessionId || ''),
    turnId: String(doc.turnId || entry?.turn?.turnId || ''),
    trigger: doc.trigger === 'auto_edit' ? 'auto_edit' : 'manual',
    ...(doc.triggerNodeId ? { triggerNodeId: String(doc.triggerNodeId) } : {}),
    ...(doc.triggerNodeTitle ? { triggerNodeTitle: String(doc.triggerNodeTitle) } : {}),
    requestedAt: String(doc.requestedAt || ''),
    revisionBefore: Number(doc.revisionBefore || 0),
    parked: Boolean(doc.parkedToolCallId),
    ...(doc.parkedToolCallId ? { toolCallId: String(doc.parkedToolCallId) } : {}),
    ...(doc.parkedToolName ? { toolName: String(doc.parkedToolName) } : {}),
    ...(Number(doc.durableTaskId || 0) > 0 ? { durableTaskId: Number(doc.durableTaskId) } : {}),
  };
}

export function createDurableTakeoverExtension({
  entry,
  takeoverSleepMs = DEFAULT_TAKEOVER_SLEEP_MS,
} = {}) {
  return defineExtension({
    name: 'beeftv.takeover.v1',
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, runtime, context) => {
          if (context?.abortSignal?.aborted || entry?.generation?.aborted) {
            return undefined;
          }
          const turnId = String(entry?.turn?.turnId || '').trim();
          const memoKey = `beeftv.takeover:${turnId}:${call.id}`;
          const existingMemo = typeof runtime?.memo === 'function'
            ? await runtime.memo(memoKey, context)
            : undefined;
          const takeover = await runtime.snapshot(TakeoverStateDoc, runtime.conversationId, context).catch(() => null);

          // 1. 若本工具之前因某次接管挂起过（包含并行多工具同时唤醒场景），即使第一个唤醒的工具
          //    已经把 TakeoverStateDoc.active 置为 false，也必须先读本任务对应的信号/已交还载荷，
          //    保证所有并行工具一致执行防覆盖拦截，绝不漏放过时写入。
          const targetTakeoverId = String(existingMemo?.takeoverId || (takeover?.active ? takeover.takeoverId : '') || '').trim();
          if (!targetTakeoverId) {
            return undefined;
          }

          const signalState = typeof runtime?.readSignal === 'function'
            ? await runtime.readSignal(UserTakeoverResumed, targetTakeoverId, context)
            : undefined;
          if (signalState) {
            await clearTakeoverSlot(runtime, context);
            if (takeover?.active && takeover.takeoverId === targetTakeoverId) {
              const resolvedVal = signalState.kind === 'value' ? signalState.value : null;
              await mutateTakeoverState(entry, (doc) => {
                if (doc.takeoverId !== targetTakeoverId) return;
                doc.active = false;
                doc.parkedToolCallId = '';
                doc.parkedToolName = '';
                doc.durableTaskId = 0;
                doc.resolvedTakeoverId = targetTakeoverId;
                doc.resolvedPayload = resolvedVal;
              }, context).catch(() => {});
              if (entry) entry.pendingTakeover = null;
            }
            if (signalState.kind === 'expired') {
              return { block: '画布接管等待已超时，请重新发送消息继续。' };
            }
            return decideFromTakeoverPayload(signalState.value, call);
          }

          // 若该 takeoverId 已被另一并行工具或竞态 handback 标记为已交还，直接应用已交还载荷。
          if (takeover?.resolvedTakeoverId === targetTakeoverId && takeover.resolvedPayload) {
            await clearTakeoverSlot(runtime, context);
            return decideFromTakeoverPayload(takeover.resolvedPayload, call);
          }
          if (!takeover?.active || takeover.takeoverId !== targetTakeoverId) {
            await clearTakeoverSlot(runtime, context);
            return undefined;
          }

          // 2. 在进入 sleep 前先落盘独立 memo，并用原子 commit 二次确认 active 未在竞态窗口中被交还。
          if (typeof runtime?.memo === 'function' && !existingMemo?.takeoverId) {
            await runtime.memo(memoKey, { takeoverId: targetTakeoverId }, context);
          }

          let racedResolvedPayload = null;
          let stillActive = true;
          await mutateTakeoverState(entry, (doc) => {
            if (!doc.active || doc.takeoverId !== targetTakeoverId) {
              stillActive = false;
              if (doc.resolvedTakeoverId === targetTakeoverId && doc.resolvedPayload) {
                racedResolvedPayload = doc.resolvedPayload;
              }
              return;
            }
            doc.parkedToolCallId = String(call.id || '');
            doc.parkedToolName = String(call.name || '');
            doc.durableTaskId = Number(runtime?.taskId || 0);
          }, context).catch(() => {});

          if (!stillActive) {
            await clearTakeoverSlot(runtime, context);
            return racedResolvedPayload ? decideFromTakeoverPayload(racedResolvedPayload, call) : undefined;
          }

          const takeoverMeta = {
            takeoverId: targetTakeoverId,
            canvasId: String(entry?.canvasId || ''),
            sessionId: String(entry?.sessionId || ''),
            turnId: String(takeover.turnId || turnId),
            trigger: takeover.trigger === 'auto_edit' ? 'auto_edit' : 'manual',
            ...(takeover.triggerNodeId ? { triggerNodeId: String(takeover.triggerNodeId) } : {}),
            ...(takeover.triggerNodeTitle ? { triggerNodeTitle: String(takeover.triggerNodeTitle) } : {}),
            requestedAt: String(takeover.requestedAt || ''),
            revisionBefore: Number(takeover.revisionBefore || 0),
            parked: true,
            toolCallId: String(call.id || ''),
            toolName: String(call.name || ''),
            durableTaskId: Number(runtime?.taskId || 0),
          };
          entry.pendingTakeover = takeoverMeta;
          await publishTakeoverSlot(runtime, takeoverMeta, context);
          return {
            sleep: {
              signals: [UserTakeoverResumed.key(targetTakeoverId)],
              until: runtime.now() + takeoverSleepMs,
            },
          };
        },
      }),
    ],
  });
}

export async function handleTakeoverRoute(req, res, {
  durable,
  liveEntry,
}) {
  const body = await readJsonBody(req);
  const canvasId = String(body.canvasId || '').trim();
  const sessionId = String(body.sessionId || '').trim();
  if (!canvasId) {
    respond(res, 400, { code: 400, reason: 'invalid_request', error: 'canvasId_required' });
    return;
  }
  const entry = liveEntry(canvasId);
  if (!entry || (sessionId && entry.sessionId !== sessionId) || !durable.isEntryBusy(entry)) {
    respond(res, 409, { code: 409, reason: 'session_not_running', error: '当前没有正在运行的助手回合' });
    return;
  }
  const existing = await readTakeoverState(entry);
  if (existing?.active && existing.takeoverId) {
    const projected = projectTakeoverFromDoc(existing, entry);
    entry.pendingTakeover = projected;
    respond(res, 200, { ok: true, alreadyActive: true, takeover: projected });
    return;
  }
  const takeoverId = String(body.takeoverId || '').trim() || `to_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const trigger = body.trigger === 'auto_edit' ? 'auto_edit' : 'manual';
  const triggerNodeId = String(body.triggerNodeId || '').trim();
  const triggerNodeTitle = String(body.triggerNodeTitle || '').trim();
  const revisionBefore = Number(body.revisionBefore || 0);
  const requestedAt = new Date().toISOString();
  const turnId = String(entry.turn?.turnId || entry.input?.turnId || '').trim();

  await mutateTakeoverState(entry, (doc) => {
    doc.active = true;
    doc.takeoverId = takeoverId;
    doc.turnId = turnId;
    doc.trigger = trigger;
    doc.triggerNodeId = triggerNodeId;
    doc.triggerNodeTitle = triggerNodeTitle;
    doc.requestedAt = requestedAt;
    doc.revisionBefore = revisionBefore;
    doc.parkedToolCallId = '';
    doc.parkedToolName = '';
    doc.durableTaskId = 0;
    doc.resolvedTakeoverId = '';
    doc.resolvedPayload = null;
  });

  const takeover = {
    takeoverId,
    canvasId: entry.canvasId,
    sessionId: entry.sessionId,
    turnId,
    trigger,
    ...(triggerNodeId ? { triggerNodeId } : {}),
    ...(triggerNodeTitle ? { triggerNodeTitle } : {}),
    requestedAt,
    revisionBefore,
    parked: false,
  };
  entry.pendingTakeover = takeover;
  broadcastTakeoverEvent(entry, { type: 'takeover_state', takeover });
  respond(res, 200, { ok: true, takeover });
}

export async function handleHandbackRoute(req, res, {
  durable,
  ops,
  ensureDescriptorsLoaded,
  liveEntry,
  followDurable,
}) {
  const body = await readJsonBody(req);
  const runtimeAuth = normalizeRuntimeAuth(body.runtimeAuth);
  const opsForwardHeaders = normalizeOpsForwardHeaders(body.opsForwardHeaders);
  const activeCtx = getRequestContext() || {};
  const mergedOpsHeaders = { ...(activeCtx.opsForwardHeaders || {}), ...opsForwardHeaders };
  const hasOpsHeaders = Object.keys(mergedOpsHeaders).length > 0;
  const canvasId = String(body.canvasId || '').trim();
  const sessionId = String(body.sessionId || '').trim();
  if (!canvasId) {
    respond(res, 400, { code: 400, reason: 'invalid_request', error: 'canvasId_required' });
    return;
  }
  const liveBefore = liveEntry(canvasId);
  const effectiveAuth = mergeRuntimeAuth(liveBefore?.runtimeAuth, runtimeAuth);
  return runWithMergedContext({
    ...(effectiveAuth ? { runtimeAuth: effectiveAuth } : {}),
    ...(hasOpsHeaders ? { opsForwardHeaders: mergedOpsHeaders } : {}),
  }, async () => {
    if (ops?.descriptors?.size === 0 && typeof ensureDescriptorsLoaded === 'function') {
      await Promise.resolve(ensureDescriptorsLoaded()).catch(() => {});
    }
    const targetSessionId = sessionId || liveBefore?.sessionId || '';
    const entry = liveBefore && (!targetSessionId || liveBefore.sessionId === targetSessionId)
      ? liveBefore
      : (targetSessionId ? await durable.activateSession(canvasId, targetSessionId, { publishPointer: false }).catch(() => null) : null);
    if (!entry) {
      respond(res, 404, { code: 404, reason: 'session_not_found' });
      return;
    }
    const doc = await readTakeoverState(entry);
    const takeoverId = String(body.takeoverId || doc?.takeoverId || '').trim();
    if (!takeoverId) {
      await clearTakeoverState(entry);
      respond(res, 409, { code: 409, reason: 'takeover_not_active' });
      return;
    }
    const action = body.action === 'cancel' ? 'cancel' : 'resume';
    const canvasChanged = body.canvasChanged === true;
    const revisionBefore = Number(body.revisionBefore ?? doc?.revisionBefore ?? 0);
    const revisionAfter = Number(body.revisionAfter ?? revisionBefore);
    const diffSummary = String(body.diffSummary || '').trim();
    const userNote = String(body.userNote || '').trim();
    const signalValue = {
      action,
      takeoverId,
      canvasChanged,
      revisionBefore,
      revisionAfter,
      diffSummary,
      userNote,
    };

    // 先原子写入已交还载荷并关闭 active：消除 beforeTool 读到 active 后尚未 sleep 的竞态挂死窗口。
    await mutateTakeoverState(entry, (draft) => {
      if (draft.takeoverId === takeoverId || !draft.takeoverId) {
        draft.active = false;
        draft.parkedToolCallId = '';
        draft.parkedToolName = '';
        draft.durableTaskId = 0;
        draft.resolvedTakeoverId = takeoverId;
        draft.resolvedPayload = signalValue;
      }
    }).catch(() => {});
    entry.pendingTakeover = null;

    // 省略 durableTaskId：广播唤醒全部正在等待同一 takeoverId 的并行休眠工具任务，绝不遗漏。
    const delivery = await durable.deliverSignal(
      canvasId,
      entry.sessionId,
      {
        signal: USER_TAKEOVER_RESUMED_SIGNAL,
        key: takeoverId,
        value: signalValue,
      },
      {
        onWoken: (wokenEntry, submission) => {
          attachEntryEphemeralContext(wokenEntry, {
            tenantKey: activeCtx.tenantKey || '',
            runtimeAuth: effectiveAuth,
            ...(hasOpsHeaders ? { opsForwardHeaders: mergedOpsHeaders } : {}),
          });
          followDurable?.(wokenEntry, submission);
        },
      },
    );

    let mode = 'signal';
    if (!delivery.ok) {
      // 竞态兜底：用户点接管时模型还在思考/吐字尚未进入下一个工具边界，此时还没有 sleeping task。
      mode = 'cleared_unparked';
      if (action === 'resume' && durable.isEntryBusy(entry) && (canvasChanged || userNote)) {
        const steerText = buildTakeoverSteerMessage(signalValue);
        await durable.supplement(entry, {
          requestId: `takeover_handback:${takeoverId}`,
          content: [{ type: 'text', text: steerText }],
          input: { message: steerText },
        }).catch(() => {});
        mode = 'steered_unparked';
      }
    }

    const handback = {
      takeoverId,
      action,
      canvasChanged,
      revisionBefore,
      revisionAfter,
      diffSummary,
      userNote,
      at: new Date().toISOString(),
    };
    broadcastTakeoverEvent(entry, { type: 'takeover_resumed', handback });
    respond(res, 200, { ok: true, mode, handback });
  });
}
