// 产品扩展、技能上下文与工具装配：与会话拥有者分离，只负责把业务工具、计划/现场/技能 section
// 与模型请求前后的钩子装配进官方 Durable Registry。
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineExtension, defineTool, GenerationTask, hook } from '@earendil-works/pi-durable';
import { createToolSearchExtension } from '@earendil-works/pi-durable/tool-search';
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode';
import { officialNativeHistory } from './native-history.mjs';
import { downgradeUnpinnedAssistantMessages } from './media-content.mjs';
import { adaptProviderPromptCache } from './prompt-cache.mjs';
import { SYSTEM_PROMPT, systemPromptForLocale } from './system-prompt.mjs';
import { SKILL_LOAD_PARAMETERS, createSkillCatalogSection, expandSkillContent, loadPinnedSkills, loadedSkillRecord,
  normalizeSkillCatalog, sameSkillPin, skillsToLoad } from './skill-resource.mjs';
import { createPersonalizationExtension } from './personalization.mjs';
import { fitRestoredSkills, latestLoadedSkillRecords, restoredSkillMessage, skillBlockVisible, upsertLoadedSkills } from './active-skills.mjs';
import { PLAN_UPDATE_PARAMETERS, applyPlanUpdate, emptyPlan, planContinuation, publicPlan, renderPlanSection } from './plan.mjs';
import {
  buildUnboundMediaReminder,
  canReuseStudioDigest,
  normalizeCanvasReadResult,
  studioContextVersionHash,
  syncMonotoneMediaCutoff,
  withCurrentStudio,
} from './studio-digest.mjs';
import { isToolPark } from './await-business-tasks.mjs';
import { mutateTurnContinuation, readTurnContinuation } from './durable-signals.mjs';
import { createCreativeCompactionExtension } from './durable-compaction.mjs';
import {
  createDurableApprovalExtension,
  redactSensitiveToolArgs,
} from './durable-approval.mjs';
import { createDurableTakeoverExtension } from './durable-takeover.mjs';
import { createDecisionCardHostTool } from './decision-card.mjs';
import {
  EDITOR_SUBAGENT_TOOL_NAMES,
  createEditorReviewHostTool,
  isRootConversation,
} from './editor-subagent.mjs';
import {
  closeSharedPhotonImages,
  createSharedFitImagesExtension,
  getSharedPhotonImages,
} from './shared-photon-images.mjs';
import { extractSafeToolErrorReason } from './durable-tool-errors.mjs';
export { extractSafeToolErrorReason };
import {
  DEFAULT_PREVIEW_MAX_IMAGES_PER_CALL,
  DEFAULT_PREVIEW_MAX_IMAGES_PER_TURN,
  countTurnPreviewImages,
  extractMcpPreviewImages,
} from './mcp-preview.mjs';

export {
  closeSharedPhotonImages,
  createSharedFitImagesExtension,
  getSharedPhotonImages,
};
import {
  createPartialOutputRetryGuard,
  normalizeModelTransportError,
  recordModelResponseDiagnostics,
} from './model-transport-error.mjs';
import { DEFERRED_HOST_TOOL_LABELS, buildHostNamespaceExtensions } from './tool-namespaces.mjs';
import { handlePostToolHotReload } from './live-hot-reload.mjs';

const CTX = BACKGROUND_CONTEXT;
const fail = (reason) => Object.assign(new Error(reason), { reason });

// 需要用户确认卡或控制本轮终止的工具只由模型直接调用，避免被 codemode 脚本文本吞掉。
const MODEL_ONLY_HOST_TOOL_LABELS = new Set([
  'skill.script.run',
  'plan.update',
  'studio.editor.review',
  'workspace.channel.upsert',
  'workspace.web_search.configure',
  'plugin.protocol.install',
  'plugin.install',
  'skill.market.install',
  'skill.github.install',
]);

export const supplementMarker = (id) => `[BEEFTV_INPUT:${id}]`;

export function supplementContent(id, content) {
  return [{ type: 'text', text: supplementMarker(id) }, ...(typeof content === 'string' ? [{ type: 'text', text: content }] : content)];
}

export function prependStudioChanges(content, diffText) {
  if (!diffText) return content;
  const text = `<canvas_changes>\n${diffText}\n</canvas_changes>`;
  if (typeof content === 'string') return `${text}\n\n${content}`;
  return [{ type: 'text', text }, ...content];
}

export function durableToolReplay(tool) {
  return tool.replay === 'safe' ? 'safe' : 'unsafe';
}

export function createDurableSkillController({ skills }) {
  // Every fresh explicit selection expands its fixed version into the user
  // message, as official `/skill:name` does. Request receipts own retry dedup.
  async function expandSelectedSkills(entry, _doc, pins, content, turnId) {
    if (!skills || !Array.isArray(pins) || !pins.length) return { content, records: [] };
    const missing = skillsToLoad(pins);
    if (!missing.length) return { content, records: [] };
    const resources = await loadPinnedSkills({ pins: missing, readVersion: (pin, signal) => skills.readVersion(entry, pin, signal, turnId) });
    return { content: expandSkillContent(content, resources), records: resources.map((resource) => loadedSkillRecord(resource, 'selected', turnId)) };
  }

  async function recordLoadedPin(entry, pin, turnId = entry.turn.turnId, options = undefined) {
    if (typeof skills?.recordLoadedPin === 'function' && pin) {
      await skills.recordLoadedPin(entry, pin, turnId, options);
    }
  }

  const invalidateSkillCaches = (entry) => {
    if (entry?.skillCatalog && Array.isArray(entry.skillCatalog.items)) {
      entry.skillCatalog.items = [];
    }
  };

  return {
    expandSelectedSkills,
    recordLoadedPin,
    invalidateSkillCaches,
  };
}

export async function installDurableExtensions({
  entry,
  registry,
  canvasId,
  sessionId,
  buildTools,
  getNamespaces = () => [],
  skills,
  skillController,
  readCanvas,
  maxPlanContinuations,
  authorization,
  refreshStudioDigest,
  persistEffects,
  state,
  update,
  runWithBudget,
  getModels,
  extensions,
  onExtensionsChanged = null,
  codemodeSandbox = null,
  dispatchDiagnostics = null,
  ensureRunTurnHandoff = null,
  opsRequest = null,
  precheckTool = null,
  enableImageFitting = true,
  maxInlineImageChars = undefined,
  nativePartStore = null,
  instructions = SYSTEM_PROMPT,
  personalizationDataDir = '',
}) {
  const { recordLoadedPin, invalidateSkillCaches } = skillController;
  const skillHashPattern = /^[a-f0-9]{64}$/;

  async function resolveSkillPinById(skillId, signal) {
    const id = String(skillId || '').trim();
    if (!skills || !id) return null;
    const doc = await state(entry);
    const loaded = (Array.isArray(doc?.loadedSkills) ? doc.loadedSkills : []).findLast((item) => item?.skillId === id && item?.versionId && skillHashPattern.test(item?.contentHash || ''));
    if (loaded) return { pin: { skillId: loaded.skillId, versionId: loaded.versionId, contentHash: loaded.contentHash }, fromActive: true };
    const find = (list) => (list || []).find((item) => item?.pin?.skillId === id);
    let item = find(entry.skillCatalog?.items);
    if (!item && typeof skills.readCatalog === 'function') {
      item = find(normalizeSkillCatalog(await skills.readCatalog(entry, signal, entry.turn.turnId, { id })));
    }
    return item ? { pin: item.pin, fromActive: false } : null;
  }

  async function resolveSkillToolArgs(toolLabel, rawArgs, _toolCallId, signal) {
    if (!skills || !['skill.file', 'skill.script.run'].includes(toolLabel)) return rawArgs;
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs;
    const skillId = typeof rawArgs.skillId === 'string' ? rawArgs.skillId.trim() : '';
    if (!skillId) return rawArgs;
    const hasValidVersion = typeof rawArgs.versionId === 'string' && rawArgs.versionId.trim().length > 0;
    const hasValidHash = typeof rawArgs.contentHash === 'string' && skillHashPattern.test(rawArgs.contentHash);
    const currentMode = entry.permissionMode || entry.generation?.permissionMode || 'canvas';
    let targetPin = null;
    let resolvedName = skillId;
    if (hasValidVersion && hasValidHash) {
      targetPin = { skillId, versionId: rawArgs.versionId.trim(), contentHash: rawArgs.contentHash };
      if (toolLabel !== 'skill.script.run') return rawArgs;
    } else {
      const resolved = await resolveSkillPinById(skillId, signal);
      if (!resolved) return rawArgs;
      targetPin = resolved.pin;
      resolvedName = resolved.pin.skillId;
    }
    if (toolLabel === 'skill.script.run' && currentMode !== 'read-only') {
      // Go Extend is idempotent: always register script pins even when loadedSkills already
      // contains the skill (e.g. after session fork/import) or the model supplied explicit pin fields.
      await recordLoadedPin(entry, targetPin, entry.turn.turnId);
      await update(entry, (doc) => {
        const existing = (Array.isArray(doc.loadedSkills) ? doc.loadedSkills : []).find((record) => sameSkillPin(record, targetPin));
        if (!existing) {
          doc.loadedSkills = upsertLoadedSkills(doc.loadedSkills, [{ ...targetPin, name: resolvedName, version: '', source: 'tool', turnId: String(entry.turn.turnId || '') }]);
        }
      });
    }
    return {
      ...rawArgs,
      skillId: targetPin.skillId,
      versionId: targetPin.versionId,
      contentHash: targetPin.contentHash,
    };
  }

  function hostTools() {
    const items = [{
      name: 'plan_update', label: 'plan.update', readOnly: true, replay: 'safe',
      description: '更新计划（整体替换）',
      parameters: PLAN_UPDATE_PARAMETERS,
      execute: async (toolCallId, args) => {
        const started = Date.now();
        let nextPlan;
        try {
          await update(entry, (doc) => {
            nextPlan = applyPlanUpdate(doc.plan, args);
            doc.plan = nextPlan;
            if (doc.active) doc.active.plan = publicPlan(nextPlan);
          });
          entry.turn.plan = publicPlan(nextPlan);
          await mutateTurnContinuation(entry, (doc) => { doc.planTouchedInTurn = true; }, CTX);
          entry.log.push({ toolCallId: toolCallId || null, tool: 'plan.update', args: args || {}, isError: false, ms: Date.now() - started });
          const isEn = entry.turn?.locale === 'en';
          return { content: [{ type: 'text', text: renderPlanSection(nextPlan, isEn ? 'en' : 'zh-CN') || (isEn ? 'Current production plan cleared.' : '当前制作计划已清空。') }] };
        } catch (error) {
          entry.log.push({ toolCallId: toolCallId || null, tool: 'plan.update', args: args || {}, isError: true, error: error.message, ms: Date.now() - started });
          throw error;
        }
      },
    }, createDecisionCardHostTool({ entry, readCanvas }), createEditorReviewHostTool({
      entry,
      getEditorTools: () => selectedHostTools.filter((t) => EDITOR_SUBAGENT_TOOL_NAMES.has(t.name)),
      getEditorExtensions: (tools) => {
        const toolNames = new Set((tools || []).map((t) => t.name));
        return [
          ...activeHostNamespaceExtensions.filter((ext) => (ext.tools || []).some((t) => toolNames.has(t.name))),
          ...(fitImagesExtension ? [fitImagesExtension] : []),
        ];
      },
    })];
    if (skills) {
      items.push({
        name: 'skill_load', label: 'skill.load', readOnly: false, replay: 'safe',
        description: '加载或卸载技能',
        parameters: SKILL_LOAD_PARAMETERS,
        execute: async (_toolCallId, args, signal) => {
          const action = args?.action === 'unload' ? 'unload' : 'load';
          const skillId = String(args?.id || '').trim();
          const isEn = entry.turn?.locale === 'en';
          if (action === 'unload') {
            if (!skillId) throw fail('invalid_params: 缺少技能 id');
            let removed = false;
            let pinnedSelected = false;
            await update(entry, (doc) => {
              const prev = Array.isArray(doc.loadedSkills) ? doc.loadedSkills : [];
              pinnedSelected = prev.some((item) => item?.skillId === skillId && item?.source === 'selected');
              const next = prev.filter((item) => item?.skillId !== skillId || item?.source === 'selected');
              removed = next.length !== prev.length;
              doc.loadedSkills = next;
            });
            if (pinnedSelected && !removed) {
              return { content: [{ type: 'text', text: isEn
                ? `Skill ${skillId} was explicitly selected by the user and stays active until changed.`
                : `技能 ${skillId} 为用户主动选用，需由用户取消，不可由助手卸下。` }] };
            }
            if (pinnedSelected && removed) {
              return { content: [{ type: 'text', text: isEn
                ? `Removed tool-loaded copy of ${skillId}; user-selected pin remains active.`
                : `已移除助手自行加载的技能 ${skillId}；用户主动选用的固定项仍保持生效。` }] };
            }
            return { content: [{ type: 'text', text: removed
              ? (isEn ? `Unloaded skill ${skillId}.` : `已卸载技能 ${skillId}，后续不再受其步骤约束。`)
              : (isEn ? `Skill ${skillId} is not currently loaded.` : `技能 ${skillId} 当前未加载。`) }] };
          }
          const resolved = await resolveSkillPinById(args?.id, signal);
          if (!resolved) throw fail('skill_not_installed: 技能目录里没有这个 id');
          const [resource] = await loadPinnedSkills({ pins: [resolved.pin], signal,
            readVersion: (pin, readSignal) => skills.readVersion(entry, pin, readSignal, entry.turn.turnId) });
          await recordLoadedPin(entry, resolved.pin, entry.turn.turnId);
          await update(entry, (doc) => {
            doc.loadedSkills = upsertLoadedSkills(doc.loadedSkills, [loadedSkillRecord(resource, 'tool', entry.turn.turnId)]);
          });
          return { content: [{ type: 'text', text: expandSkillContent(
            isEn
              ? 'Reference the skill above as needed; call skill_load({ id, action: "unload" }) when switching topics.'
              : '按当前任务需要参考上面技能；切换话题时可调用 skill_load({ id, action: "unload" })。',
            [resource],
          ) }] };
        },
      });
    }
    return items;
  }

  const wrappedHostTools = new Map();
  function wrapHostTool(tool) {
    let wrapped = wrappedHostTools.get(tool.name);
    if (!wrapped) {
      wrapped = defineTool({
        name: tool.name, description: tool.description + (tool.label === 'skill.script.run'
          ? '。首次运行需用户确认并结束本轮；plan_update 可与本调用同一次响应发出。'
          : ''), parameters: tool.parameters,
        replay: durableToolReplay(tool),
        executionMode: tool.readOnly === true && tool.label !== 'skill.script.run' ? 'parallel' : 'sequential',
        ...((tool.assistantDeferred === true || (tool.assistantDeferred === undefined && DEFERRED_HOST_TOOL_LABELS.has(tool.label))) ? { deferred: true } : {}),
        ...(MODEL_ONLY_HOST_TOOL_LABELS.has(tool.label) ? { callers: ['model'] } : {}),
        ...(['media.overview', 'media.inspect', 'media.check', 'media.review', 'media.analyze_facts', 'media.compile_facts', 'media.transcribe'].includes(tool.label)
          ? { outputLimits: { maxBytes: 64 * 1024 * 1024, maxLines: 100000 } }
          : tool.label === 'file.read'
            ? { outputLimits: { maxBytes: 16 * 1024 * 1024, maxLines: 4000 } }
            : ['skill.load', 'skill.file', 'model.catalog'].includes(tool.label)
              ? { outputLimits: { maxBytes: 128 * 1024, maxLines: 4000 } }
              : {}),
        ...(typeof tool.cancel === 'function' ? { cancel: (args, api, context) => tool.cancel(args, api, context) } : {}),
        execute: async (args, api, context) => {
          try {
            const pendingScriptProposalCount = (entry.turn.scriptProposals || []).filter((item) => item?.status === 'pending').length;
            const resolvedArgs = await resolveSkillToolArgs(tool.label, args, String(api.taskId), context.abortSignal);
            if (!tool.readOnly) {
              entry._observedCanvasResult = null;
            }
            // Bridge tools return {content} or a pure Pi ToolPark ({kind:'sleep'|'wait'}); never mix result fields into a park.
            const rawResult = await runWithBudget(entry, () => tool.execute(String(api.taskId), resolvedArgs, context.abortSignal,
              { executeTool: (name, params, options) => api.executeTool(name, params, context, options),
                reportProgress: (progress) => api.details({ beeftvProgress: progress }, context),
                onCanvasObserved: (observed) => {
                  if (!observed || typeof observed !== 'object') return;
                  const nextRev = observed?.canvas?.revision;
                  const prev = entry._observedCanvasResult;
                  if (
                    prev?.canvasId === entry.canvasId
                    && Number.isSafeInteger(prev.result?.canvas?.revision)
                    && Number.isSafeInteger(nextRev)
                    && nextRev < prev.result.canvas.revision
                  ) {
                    return;
                  }
                  entry._observedCanvasResult = { canvasId: entry.canvasId, result: observed };
                },
                durableApi: api,
                durableContext: context }));
            if (isToolPark(rawResult)) {
              entry._authorizedRound = null;
              return rawResult;
            }
            const { content, ...result } = rawResult;
            await mutateTurnContinuation(entry, (doc) => { doc.toolCalledSinceYield = true; }, context);
            if (!tool.readOnly && result.isError !== true && typeof readCanvas === 'function') {
              // Defer post-write studio digest refresh to GenerationTask.afterTools so a
              // multi-write tool round (or codemode batch) refreshes the canvas snapshot once
              // instead of calling op.canvas.get after every individual write tool.
              entry.studioDigestDirtyAfterTools = true;
            }
            await handlePostToolHotReload({
              toolLabel: tool.label,
              rawResult,
              entry,
              update,
              recordLoadedPin,
              invalidateSkillCaches,
              onExtensionsChanged,
            });
            // Official Durable ends only when every call in this response requests termination.
            // 同批 plan_update 的终止控制已收归 ToolHooks.afterTool，不再依赖 doc.roundProposes。
            const scriptProposed = tool.label === 'skill.script.run' && result.isError !== true &&
              (entry.turn.scriptProposals || []).filter((item) => item?.status === 'pending').length > pendingScriptProposalCount;
            const errorReason = result.isError === true ? extractSafeToolErrorReason(rawResult) : '';
            const details = errorReason
              ? { ...(result.details && typeof result.details === 'object' ? result.details : {}), errorReason }
              : result.details;
            return {
              ...result,
              ...(details !== undefined ? { details } : {}),
              output: content,
              ...(scriptProposed ? { control: { ...result.control, terminate: true } } : {}),
            };
          } catch (error) {
            if (!context.abortSignal?.aborted) {
              const errorReason = extractSafeToolErrorReason(error);
              if (errorReason) {
                try { await api.details({ errorReason }, context); } catch { /* best-effort diagnostic metadata */ }
              }
            }
            throw error;
          } finally {
            entry.studioDigestFreshForNextRequest = false;
            await persistEffects(entry);
          }
        },
      });
      wrappedHostTools.set(tool.name, wrapped);
    }
    return wrapped;
  }

  entry.pluginReadOnlyToolNames = new Set();

  function projectHostTools(mode) {
    entry.permissionMode = mode;
    entry.generation.permissionMode = mode;
    const projected = [...buildTools(canvasId, entry.log, entry.generation, entry.turn, sessionId), ...hostTools()];
    entry.readOnlyToolNames = new Set([
      ...projected
        .filter((tool) => tool.readOnly === true && tool.label !== 'skill.script.run')
        .map((tool) => tool.name),
      ...(entry.pluginReadOnlyToolNames || []),
    ]);
    return projected.map((tool) => ({
      ...wrapHostTool(tool),
      label: tool.label,
      category: tool.category || '',
      parameters: tool.parameters,
    }));
  }

  let selectedHostTools = projectHostTools(entry.generation.permissionMode || 'full-access');
  let hostToolSignature = selectedHostTools.map((tool) => tool.name).join('\0');
  const toolSearchExt = createToolSearchExtension();
  const codemodeExt = codemodeSandbox
    ? createCodemodeExtension({ sandbox: codemodeSandbox, models: false, inlineBudget: 0 })
    : null;
  const builtinExtensionTools = [
    ...(toolSearchExt.tools || []),
    ...(codemodeExt?.tools || []),
  ];
  entry.pluginExtensions = [];
  entry.pluginTools = [];
  entry.pluginToolByName = new Map();
  entry.pendingHostToolsRefresh = false;
  entry.toolNames = [...selectedHostTools, ...builtinExtensionTools].map((tool) => tool.name);

  function wrapPluginExtensionForEntry(rawExtension) {
    if (!rawExtension || typeof rawExtension !== 'object') return null;
    if (!Array.isArray(rawExtension.tools) || rawExtension.tools.length === 0) {
      return rawExtension;
    }
    const wrappedTools = rawExtension.tools.map((pluginTool) => defineTool({
      ...pluginTool,
      name: pluginTool.name,
      description: pluginTool.description || pluginTool.name,
      parameters: pluginTool.parameters || { type: 'object', properties: {} },
      replay: durableToolReplay(pluginTool),
      executionMode: pluginTool.executionMode || 'sequential',
      ...(pluginTool.deferred === true ? { deferred: true } : {}),
      ...(Array.isArray(pluginTool.callers) && pluginTool.callers.length > 0 ? { callers: pluginTool.callers } : {}),
      ...(pluginTool.structuredOutputSchema ? { structuredOutputSchema: pluginTool.structuredOutputSchema } : {}),
      execute: async (args, api, context) => {
        const started = Date.now();
        try {
          const rawResult = await runWithBudget(entry, () => pluginTool.execute(args, api, context));
          if (isToolPark(rawResult)) {
            entry._authorizedRound = null;
            return rawResult;
          }
          await mutateTurnContinuation(entry, (doc) => { doc.toolCalledSinceYield = true; }, context);
          const output = rawResult?.output ?? rawResult?.content ?? [];
          const isError = rawResult?.isError === true;
          let previewImages;
          if (!isError && pluginTool.mcpServer) {
            const remaining = Math.max(0, DEFAULT_PREVIEW_MAX_IMAGES_PER_TURN - countTurnPreviewImages(entry.log));
            if (remaining > 0) {
              const extracted = await extractMcpPreviewImages(output, {
                maxImages: Math.min(DEFAULT_PREVIEW_MAX_IMAGES_PER_CALL, remaining),
              }).catch(() => []);
              if (extracted.length > 0) previewImages = extracted;
            }
          }
          entry.log.push({
            toolCallId: String(api?.callId || api?.taskId || '') || null,
            tool: pluginTool.name,
            label: pluginTool.label || pluginTool.name,
            args: redactSensitiveToolArgs(args || {}),
            isError,
            ms: Date.now() - started,
            ...(previewImages ? { previewImages } : {}),
          });
          const errorReason = isError ? extractSafeToolErrorReason(rawResult, pluginTool.mcpServer ? 'mcp_tool_error' : '') : '';
          const details = errorReason
            ? { ...(rawResult?.details && typeof rawResult.details === 'object' ? rawResult.details : {}), errorReason }
            : rawResult?.details;
          return {
            ...rawResult,
            ...(details !== undefined ? { details } : {}),
            output,
            ...(rawResult?.structuredOutput !== undefined ? { structuredOutput: rawResult.structuredOutput } : {}),
          };
        } catch (error) {
          if (!context?.abortSignal?.aborted && typeof api?.details === 'function') {
            const errorReason = extractSafeToolErrorReason(error, pluginTool.mcpServer ? 'mcp_tool_error' : '');
            if (errorReason) {
              try { await api.details({ errorReason }, context); } catch { /* best-effort diagnostic metadata */ }
            }
          }
          entry.log.push({
            toolCallId: String(api?.callId || api?.taskId || '') || null,
            tool: pluginTool.name,
            label: pluginTool.label || pluginTool.name,
            args: redactSensitiveToolArgs(args || {}),
            isError: true,
            error: error.message,
            ms: Date.now() - started,
          });
          throw error;
        } finally {
          entry.studioDigestFreshForNextRequest = false;
          await persistEffects(entry);
        }
      },
    }));
    return defineExtension({
      ...rawExtension,
      tools: wrappedTools,
    });
  }

  const creativeCompactionExt = createCreativeCompactionExtension({
    entry,
    state,
  });

  function applyPluginExtensionsToRegistry(rawExtensions) {
    const nextWrapped = (Array.isArray(rawExtensions) ? rawExtensions : [])
      .map((ext) => wrapPluginExtensionForEntry(ext))
      .filter(Boolean);
    for (const prev of entry.pluginExtensions) {
      if (!nextWrapped.some((next) => next.name === prev.name)) {
        registry.uninstall(prev);
      }
    }
    for (const ext of nextWrapped) {
      registry.install(ext);
    }
    // 始终把默认创作态压缩钩子放在自定义扩展之后，允许插件/测试显式覆盖 beforeCompact。
    registry.uninstall(creativeCompactionExt);
    registry.install(creativeCompactionExt);
    entry.pluginExtensions = nextWrapped;
    entry.pluginTools = nextWrapped.flatMap((ext) => ext.tools || []);
    entry.pluginToolByName = new Map(entry.pluginTools.filter((t) => t?.name).map((t) => [t.name, t]));
    const prevPluginReadOnly = entry.pluginReadOnlyToolNames || new Set();
    for (const prevName of prevPluginReadOnly) {
      entry.readOnlyToolNames?.delete(prevName);
    }
    const nextPluginReadOnly = new Set();
    for (const rawExt of Array.isArray(rawExtensions) ? rawExtensions : []) {
      for (const t of rawExt?.tools || []) {
        if (t?.readOnly === true && t?.name) nextPluginReadOnly.add(t.name);
      }
    }
    entry.pluginReadOnlyToolNames = nextPluginReadOnly;
    for (const name of nextPluginReadOnly) {
      entry.readOnlyToolNames?.add(name);
    }
    entry.toolNames = [...selectedHostTools, ...builtinExtensionTools, ...entry.pluginTools].map((tool) => tool.name);
  }

  const operationExtension = defineExtension({
    name: 'beeftv.operations.v1',
    hooks: [hook(GenerationTask, {
      beforeProviderRequest: ({ model, payload }) => {
        const adapted = adaptProviderPromptCache(payload, model?.api);
        return adapted === payload ? undefined : { payload: adapted };
      },
      afterResponse: async (message, ...rest) => {
        if (message?.stopReason === 'error' && entry.budget?.failure?.reason) {
          // Budget refusal thrown inside fetch can be wrapped by SDKs as a retryable "Connection error."
          // Surface the terminal machine code so Pi Durable never wastes retries after budget exhaustion.
          message.errorMessage = entry.budget.failure.reason;
        }
        const normalized = normalizeModelTransportError(message, ...rest);
        recordModelResponseDiagnostics(dispatchDiagnostics, entry, message, normalized);
      },
      afterTools: async (_assistant, _results, _runtime, context) => {
        if (!isRootConversation(_runtime, entry)) return;
        entry._authorizedRound = null;
        if (!context?.abortSignal?.aborted && !entry.generation?.aborted && !entry.disposed && entry.pendingPluginExtensions && typeof entry.flushPendingPluginExtensions === 'function') {
          await entry.flushPendingPluginExtensions(context?.abortSignal).catch((error) => {
            console.error(`agent-host: afterTools 热重载插件失败：${error?.message || error}`);
          });
        }
        const dirty = entry.studioDigestDirtyAfterTools === true;
        entry.studioDigestDirtyAfterTools = false;
        const observed = entry._observedCanvasResult;
        if (typeof readCanvas !== 'function') {
          entry._observedCanvasResult = null;
          return;
        }
        if (context?.abortSignal?.aborted || entry.generation?.aborted || entry.turn?.canvasContextChanged) {
          entry._observedCanvasResult = null;
          return;
        }
        let needsRefresh = dirty;
        const latestWriteRev = entry.turn?.latestWriteRevision?.[entry.canvasId];
        if (!needsRefresh && Number.isSafeInteger(latestWriteRev) && latestWriteRev > 0) {
          const currentState = await state(entry);
          const snapRev = currentState?.lastStudioSnapshotRevision;
          if (!Number.isSafeInteger(snapRev) || latestWriteRev > snapRev) {
            needsRefresh = true;
          }
        }
        if (!needsRefresh) return;
        entry._observedCanvasResult = null;
        await refreshStudioDigest(entry, entry.turn.turnId, {
          selectedNodeIds: entry.input?.selectedNodeIds || [],
          computeDiff: false,
          signal: context?.abortSignal,
          prefetchedCanvasResult: observed?.canvasId === entry.canvasId ? observed.result : null,
        });
        if (entry.turn.studioReadAvailable === true) entry.studioDigestFreshForNextRequest = true;
      },
      beforeRequest: async (request, _runtime, context) => {
        entry.studioDigestDirtyAfterTools = false;
        const observed = entry._observedCanvasResult;
        entry._observedCanvasResult = null;
        if (entry.budget?.failure?.reason || (entry.budget?.maxRequests > 0 && entry.budget.requests >= entry.budget.maxRequests)) {
          return;
        }
        for (;;) {
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          if (entry.generation.pendingInput?.state === 'pending') await entry.generation.pendingInput.promise;
          if (entry.generation.aborted) throw fail('aborted');
          if (typeof ensureRunTurnHandoff === 'function') {
            await ensureRunTurnHandoff(_runtime, context);
          }
          let auth;
          try {
            auth = await authorization(entry, entry.turn.turnId);
          } catch (error) {
            if (!entry.generation.aborted && !context?.abortSignal?.aborted) {
              const reason = error?.reason || 'turn_authorization_unavailable';
              entry.generation.toolGateFailure = { reason, message: error?.message || reason };
              await persistEffects(entry).catch(() => {});
            }
            throw error;
          }
          entry._authorizedRound = null;
          if (Number.isSafeInteger(auth?.revision) && auth.revision >= 0) {
            entry.turn.latestCanvasRevision = { ...(entry.turn.latestCanvasRevision || {}), [entry.canvasId]: auth.revision };
          }
          let studioDiff = '';
          let nativeDoc = await state(entry);
          const freshFromPriorPhase = entry.studioDigestFreshForNextRequest === true;
          entry.studioDigestFreshForNextRequest = false;
          const canSkipStudioRefresh =
            entry.turn.studioReadAvailable === true
            && !entry.turn.canvasContextChanged
            && canReuseStudioDigest(entry, nativeDoc, auth, entry.input?.selectedNodeIds || [], {
              allowFreshWithoutContextVersion: freshFromPriorPhase,
            });
          if (typeof readCanvas === 'function' && !canSkipStudioRefresh) {
            const normalizedObserved = observed ? normalizeCanvasReadResult(observed.result, entry.canvasId) : null;
            const hasAuthContextVersion =
              typeof auth?.studioContextVersion === 'string' && auth.studioContextVersion.length > 0;
            const prefetchedCanvasResult =
              normalizedObserved
              && (!Number.isSafeInteger(auth?.revision) || normalizedObserved.revision >= auth.revision)
              && (!hasAuthContextVersion || studioContextVersionHash(normalizedObserved) === auth.studioContextVersion)
                ? observed.result
                : null;
            studioDiff = await refreshStudioDigest(entry, entry.turn.turnId, {
              selectedNodeIds: entry.input?.selectedNodeIds || [],
              computeDiff: true,
              signal: context.abortSignal,
              prefetchedCanvasResult,
            });
            nativeDoc = await state(entry);
          }
          if (entry.generation.aborted) throw fail('aborted');
          const active = nativeDoc.active;
          entry.nativeHistory = await officialNativeHistory(entry, nativeDoc, CTX);
          if (entry.budget) { entry.budget.nativeHistory = entry.nativeHistory; entry.budget.sessionId = entry.sessionId; }
          if (entry.generation.pendingInput?.state === 'pending') continue;
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          // Release the conflict fence once current canvas evidence is available
          // (either at the next decision boundary or after an explicit canvas.get).
          if (entry.turn.studioReadAvailable === true) entry.turn.canvasContextChanged = false;
          // A recovered generation may already have checkpointed its prepared
          // request before steering was queued. Overlay only missing durable user
          // inputs through the official request hook; the queue still owns their
          // transcript placement. This prevents replaying a stale prepared intent.
          let baseMessages = request.messages;
          const contextView = await _runtime.context(_runtime.conversationId, context);
          const messageEntryId = new Map();
          for (let index = 0; index < (contextView?.entries || []).length; index += 1) {
            const item = contextView.entries[index];
            for (const msg of contextView.contributions?.[index] || item.model || []) {
              if (msg && typeof msg === 'object') messageEntryId.set(msg, item.id);
            }
          }
          // 新会话的条目从固定渠道亲和性之后开始，签名与 cache_control 可以原样复用；
          // 升级前未固定的旧条目签名来自随机上游节点，继续重发会触发 Invalid signature。
          const affinityMinEntryId = typeof nativeDoc?.affinityMinEntryId === 'number' ? nativeDoc.affinityMinEntryId : Infinity;
          if (affinityMinEntryId > 1) {
            const unpinnedAssistants = new Set();
            const unpinnedSignatures = new Set();
            for (let index = 0; index < contextView.entries.length; index += 1) {
              const item = contextView.entries[index];
              if (item.id >= affinityMinEntryId) continue;
              for (const msg of contextView.contributions?.[index] || item.model || []) {
                if (msg?.role !== 'assistant') continue;
                unpinnedAssistants.add(msg);
                for (const block of msg.content || []) {
                  if (block?.type === 'thinking' && typeof block.thinkingSignature === 'string' && block.thinkingSignature) {
                    unpinnedSignatures.add(block.thinkingSignature);
                  }
                }
              }
            }
            if (entry.budget) entry.budget.unpinnedSignatures = unpinnedSignatures;
            baseMessages = downgradeUnpinnedAssistantMessages(baseMessages, unpinnedAssistants);
          } else if (entry.budget) {
            entry.budget.unpinnedSignatures = undefined;
          }
          for (const input of active?.supplementContents || []) {
            if (!JSON.stringify(baseMessages).includes(supplementMarker(input.requestId))) {
              baseMessages = [...baseMessages, { role: 'user', content: supplementContent(input.requestId, input.content), timestamp: Date.now() }];
            }
          }
          const cutoffEval = await syncMonotoneMediaCutoff(_runtime, context, baseMessages, messageEntryId, {
            maxInlineImageChars,
            nativePartStore,
          });
          let restoredSkillsText = '';
          const latestLoaded = latestLoadedSkillRecords(nativeDoc?.loadedSkills)
            .filter((rec) => rec?.skillId && rec?.versionId && skillHashPattern.test(rec?.contentHash || ''));
          if (skills && typeof skills.readVersion === 'function' && latestLoaded.length > 0) {
            const selectedLoaded = latestLoaded.filter((rec) => rec.source === 'selected');
            const toolLoaded = latestLoaded.filter((rec) => rec.source !== 'selected').slice(-2);
            // Put selected pins last so fitRestoredSkills (which retains from the tail) never drops user-selected skills.
            const candidates = [...toolLoaded, ...selectedLoaded];
            // Skip freshly hot-upgraded pins (updated via JSON tool result in the live turn, not lost to compaction).
            const missingRecs = candidates.filter((rec) => rec.hotUpgraded !== true && !skillBlockVisible(baseMessages, rec));
            if (missingRecs.length > 0) {
              const agent = await _runtime.agent(context);
              const ref = agent.model;
              const model = ref ? _runtime.models.getModel(ref.provider, ref.modelId) : undefined;
              const restored = [];
              for (const rec of missingRecs) {
                const pin = { skillId: rec.skillId, versionId: rec.versionId, contentHash: rec.contentHash };
                try {
                  const [resource] = await loadPinnedSkills({
                    pins: [pin],
                    signal: context.abortSignal,
                    readVersion: (target, readSignal) => skills.readVersion(entry, target, readSignal, entry.turn.turnId),
                  });
                  if (resource) restored.push(resource);
                } catch (error) {
                  // Only explicit user-selected /skill pins fail closed on restore;
                  // self-loaded reference skills are best-effort.
                  if (rec.source !== 'selected') continue;
                  if (!entry.generation.aborted && !context?.abortSignal?.aborted) {
                    const reason = error?.reason || 'skill_version_unavailable';
                    entry.generation.toolGateFailure = { reason, message: error?.message || `技能正文恢复失败: ${pin.skillId}` };
                    await persistEffects(entry).catch(() => {});
                  }
                  throw error;
                }
              }
              if (restored.length > 0) {
                restoredSkillsText = restoredSkillMessage(fitRestoredSkills(restored, model?.contextWindow), Date.now(), entry.turn?.locale || 'zh-CN').content[0].text;
              }
            }
          }
          const studioDigest =
            typeof readCanvas === 'function'
              ? [nativeDoc.studioDigestText, studioDiff].filter(Boolean).join('\n')
              : '';
          const messages = withCurrentStudio(baseMessages, studioDigest, {
            includeStudio: typeof readCanvas === 'function',
            planText: renderPlanSection(nativeDoc?.plan, entry.turn?.locale || 'zh-CN') || '',
            restoredSkillsText,
            mediaCutoffEntryId: cutoffEval.cutoffEntryId,
            mediaCutoffMessageIndex: cutoffEval.cutoffMessageIndex,
            messageEntryId,
          });
          entry.generation.modelEpoch = active?.intentEpoch || 0;
          await persistEffects(entry);
          if (entry.generation.pendingInput?.state === 'pending') continue;
          if ((active?.intentEpoch || 0) !== entry.generation.intentEpoch) continue;
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          entry._authorizedRound = {
            turnId: entry.turn.turnId,
            intentEpoch: entry.generation.intentEpoch || 0,
            modelEpoch: entry.generation.modelEpoch || 0,
          };
          if (messages !== request.messages) return { messages };
          return;
        }
      },
      onYield: async (message, _runtime, context) => {
        if (!isRootConversation(_runtime, entry)) return;
        if (message?.stopReason === 'length') return;
        if (entry.generation.aborted || entry.generation.pendingInput?.state === 'pending' || entry.generation.pendingInputError) return;
        if ((entry.turn.scriptProposals || []).some((item) => item?.status === 'pending')) return;
        const doc = await state(entry);
        if (doc?.active?.stopped || (doc?.active?.supplementIds?.length || 0) > 0) return;
        const cont = await readTurnContinuation(entry, context);
        if (!cont.unboundReminderSent && entry.turn.createdNodeIds?.length > 0 && typeof readCanvas === 'function') {
          const latestRev = entry.turn.latestCanvasRevision?.[entry.canvasId];
          const canReuseSnap =
            entry._lastCanvasSnapshot
            && !entry.turn.canvasContextChanged
            && !entry.studioDigestDirtyAfterTools
            && Number.isSafeInteger(latestRev)
            && entry._lastCanvasSnapshot.revision === latestRev;
          const canvas = canReuseSnap
            ? entry._lastCanvasSnapshot.canvas
            : await readCanvas(entry, undefined, entry.turn.turnId).catch(() => null);
          const reminder = buildUnboundMediaReminder(canvas, entry.turn.createdNodeIds);
          if (reminder) {
            await mutateTurnContinuation(entry, (draft) => { draft.unboundReminderSent = true; }, context);
            return { kind: 'continue', continue: reminder };
          }
        }
        if (!cont.planTouchedInTurn || !cont.toolCalledSinceYield) return;
        const prompt = planContinuation(doc?.plan, {
          continuations: cont.planContinuations || 0,
          maxContinuations: maxPlanContinuations,
          locale: entry.turn?.locale || 'zh-CN',
        });
        if (!prompt) return;
        await mutateTurnContinuation(entry, (draft) => {
          draft.planContinuations = (draft.planContinuations || 0) + 1;
          draft.toolCalledSinceYield = false;
        }, context);
        return { kind: 'continue', continue: prompt };
      },
    })],
  });

  const takeoverExtension = createDurableTakeoverExtension({ entry });
  const approvalExtension = createDurableApprovalExtension({
    entry,
    opsRequest,
    precheckTool,
    authorization,
  });

  let activeHostNamespaceExtensions = [];
  let fitImagesExtension = null;

  function installHostNamespaceExtensions(tools) {
    const nsExts = buildHostNamespaceExtensions({ tools, namespaces: getNamespaces() });
    for (const ext of nsExts) {
      registry.install(ext);
    }
    activeHostNamespaceExtensions = nsExts;
    return nsExts;
  }

  registry.install(operationExtension);
  installHostNamespaceExtensions(selectedHostTools);
  registry.install(takeoverExtension);
  registry.install(approvalExtension);
  if (enableImageFitting) {
    try {
      fitImagesExtension = await createSharedFitImagesExtension();
      registry.install(fitImagesExtension);
    } catch (error) {
      console.error(`agent-host: Photon 图片预压缩扩展初始化失败（退回原图传递）：${error?.message || error}`);
    }
  }
  registry.install(toolSearchExt);
  if (codemodeExt) registry.install(codemodeExt);
  let configureQueue = Promise.resolve();
  function syncActiveTools() {
    const activeTools = [...selectedHostTools, ...builtinExtensionTools, ...entry.pluginTools];
    entry.toolNames = activeTools.map((tool) => tool.name);
    const next = configureQueue.catch(() => {}).then(async () => {
      const latestTools = [...selectedHostTools, ...builtinExtensionTools, ...entry.pluginTools];
      entry.toolNames = latestTools.map((tool) => tool.name);
      if (entry.root) {
        const resolvedInstructions =
          instructions === SYSTEM_PROMPT && entry.sessionLocale
            ? systemPromptForLocale(entry.sessionLocale)
            : instructions;
        entry._configuredInstructions = resolvedInstructions;
        await entry.root.configure({
          tools: latestTools,
          instructions: resolvedInstructions,
        }, CTX);
      }
    });
    configureQueue = next;
    return next;
  }
  entry.syncSessionLocale = async () => {
    const target =
      instructions === SYSTEM_PROMPT && entry.sessionLocale
        ? systemPromptForLocale(entry.sessionLocale)
        : instructions;
    if (entry._configuredInstructions === target) return;
    await syncActiveTools();
  };

  entry.hasHostToolsDrift = (mode = entry.permissionMode || entry.generation.permissionMode || 'full-access') => {
    const probeGeneration = { ...entry.generation, permissionMode: mode };
    const projected = [...buildTools(canvasId, entry.log, probeGeneration, entry.turn, sessionId), ...hostTools()];
    return projected.map((tool) => tool.name).join('\0') !== hostToolSignature;
  };
  entry.configurePermission = async (mode) => {
    selectedHostTools = projectHostTools(mode);
    hostToolSignature = selectedHostTools.map((tool) => tool.name).join('\0');
    entry.pendingHostToolsRefresh = false;
    installHostNamespaceExtensions(selectedHostTools);
    await syncActiveTools();
  };
  entry.refreshHostTools = async () => {
    if (entry.readOnlyHandle) return;
    const mode = entry.permissionMode || entry.generation.permissionMode || 'full-access';
    if (!entry.pendingHostToolsRefresh && !entry.hasHostToolsDrift(mode)) return;
    if (entry.busy || entry.compacting) {
      entry.pendingHostToolsRefresh = true;
      return;
    }
    await entry.configurePermission(mode);
  };
  entry.reloadPluginExtensions = async (newExtensions) => {
    if (entry.busy || entry.compacting) {
      entry.pendingPluginExtensions = Array.isArray(newExtensions) ? [...newExtensions] : [];
      return;
    }
    entry.pendingPluginExtensions = null;
    applyPluginExtensionsToRegistry(newExtensions);
    await syncActiveTools();
  };
  entry.flushPendingPluginExtensions = async (abortSignal = null) => {
    if (entry.disposed || entry.compacting || (entry.compactingHookCount || 0) > 0) return false;
    if (abortSignal?.aborted || entry.generation?.aborted) return false;
    let flushed = false;
    while (entry.pendingPluginExtensions) {
      if (entry.disposed || entry.compacting || (entry.compactingHookCount || 0) > 0) break;
      if (abortSignal?.aborted || entry.generation?.aborted) break;
      const pending = entry.pendingPluginExtensions;
      entry.pendingPluginExtensions = null;
      try {
        applyPluginExtensionsToRegistry(pending);
        await syncActiveTools();
        flushed = true;
      } catch (error) {
        if (!entry.pendingPluginExtensions) entry.pendingPluginExtensions = pending;
        console.error(`agent-host: 回合边界热重载插件扩展失败（保留待下次重试）：${error?.message || error}`);
        throw error;
      }
    }
    return flushed;
  };

  if (personalizationDataDir) {
    registry.install(createPersonalizationExtension({ dataDir: personalizationDataDir }));
  }
  if (skills) {
    registry.install(defineExtension({
      name: 'beeftv.skills.v1',
      sections: [
        createSkillCatalogSection({
          readCatalog: (signal) => {
            const requestedTurnId = entry.turn.turnId;
            return skills.readCatalog(entry, signal, requestedTurnId).then((catalog) => {
              entry._lastRefreshedCatalogTurnId = requestedTurnId;
              return catalog;
            });
          },
          cache: entry.skillCatalog,
          getToolNames: () => entry.toolNames || [],
          shouldRefresh: () => entry._skillCatalogTurnId !== entry.turn.turnId,
          onRefreshed: () => { entry._skillCatalogTurnId = entry._lastRefreshedCatalogTurnId || entry.turn.turnId; },
        }),
      ],
    }));
  }
  applyPluginExtensionsToRegistry(await extensions(entry));

  let models = await getModels(entry);
  models = createPartialOutputRetryGuard({ entry, models, ctx: CTX });

  return { tools: [...selectedHostTools, ...builtinExtensionTools, ...entry.pluginTools], models };
}
