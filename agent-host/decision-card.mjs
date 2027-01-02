// 原生交互决策卡（assistant_decision_card）：
// 覆盖 6 种创作高频拍板场景（question / asset_input / media_pick / media_compare / plan_choice / interactive_widget），
// 底层复用 Pi Durable 原生 defineSignal + sleep 原地休眠唤醒（0 Token、跨刷新/重启不丢）。
// 严格边界：决策卡仅收集用户方向/选择，绝不绕过 Go 侧付费审批与预算包门禁。
import crypto from 'node:crypto';
import { DecisionCardSubmitted } from './durable-signals.mjs';

export const DECISION_CARD_TOOL_NAME = 'assistant_decision_card';
export const DEFAULT_DECISION_CARD_SLEEP_MS = 24 * 60 * 60 * 1000;

export const DECISION_CARD_TYPES = new Set([
  'question',
  'asset_input',
  'media_pick',
  'media_compare',
  'plan_choice',
  'interactive_widget',
]);

export const MAX_WIDGET_HTML_BYTES = 48 * 1024;
export const MAX_WIDGET_STATE_BYTES = 16 * 1024;
export const MIN_WIDGET_HEIGHT = 160;
export const MAX_WIDGET_HEIGHT = 640;
export const DEFAULT_WIDGET_HEIGHT = 320;

export const DECISION_CARD_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['cardType', 'title'],
  properties: {
    cardType: {
      type: 'string',
      enum: ['question', 'asset_input', 'media_pick', 'media_compare', 'plan_choice', 'interactive_widget'],
      description: '决策卡类型：question（1–4题选择）、asset_input（要素材）、media_pick（画布挑拣）、media_compare（并排对比）、plan_choice（方案拍板）、interactive_widget（仅前5类无法表达的离线沙盒小工具：算表/矩阵/滑块）。',
    },
    title: { type: 'string', description: '卡片简短标题（不超过 60 字）。' },
    summary: { type: 'string', description: '一句背景说明（可选，不超过 160 字）。' },
    questions: {
      type: 'array',
      description: '仅 cardType="question" 时必填：1–4 道选择题。',
      items: {
        type: 'object',
        required: ['id', 'prompt', 'options'],
        properties: {
          id: { type: 'string' },
          prompt: { type: 'string' },
          multiSelect: { type: 'boolean' },
          options: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'label'],
              properties: {
                id: { type: 'string' },
                label: { type: 'string' },
                description: { type: 'string' },
                recommended: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
    mediaKind: {
      type: 'string',
      enum: ['image', 'video', 'audio', 'any'],
      description: '仅 cardType="asset_input" 时使用：所需素材类型。',
    },
    minCount: { type: 'number' },
    maxCount: { type: 'number' },
    allowAiFallback: { type: 'boolean', description: '仅 asset_input：是否提供「先让 AI 帮我生成替代」选项。' },
    fallbackLabel: { type: 'string', description: '仅 asset_input：AI 替代按钮文案，例如「先帮我生成主角定妆图」。' },
    selectionMode: {
      type: 'string',
      enum: ['single', 'multi'],
      description: '仅 cardType="media_pick" 时使用。',
    },
    minSelect: { type: 'number' },
    maxSelect: { type: 'number' },
    items: {
      type: 'array',
      description: '仅 cardType="media_pick" 或 "media_compare" 时必填：绑定当前画布已有节点 ID。',
      items: {
        type: 'object',
        required: ['id', 'nodeId', 'label'],
        properties: {
          id: { type: 'string' },
          nodeId: { type: 'string' },
          label: { type: 'string' },
          caption: { type: 'string' },
          recommended: { type: 'boolean' },
        },
      },
    },
    issueTags: {
      type: 'array',
      items: { type: 'string' },
      description: '仅 cardType="media_compare" 可选：快捷问题勾选标签。',
    },
    options: {
      type: 'array',
      description: '仅 cardType="plan_choice" 时必填：2–4 个并列方案。',
      items: {
        type: 'object',
        required: ['id', 'title', 'description'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          estimateText: { type: 'string' },
          badge: { type: 'string' },
          recommended: { type: 'boolean' },
        },
      },
    },
    widgetHtml: {
      type: 'string',
      description: 'interactive_widget 必填：离线 HTML/CSS/JS（≤48KB）。用 beeftvWidget.initialState/setState 同步，勿画重复提交键或 form。',
    },
    widgetInitialState: {
      type: 'object',
      description: 'interactive_widget 可选初始 JSON（≤16KB）。',
    },
    widgetHeight: {
      type: 'number',
      description: 'interactive_widget 可选高度 px（160–640）。',
    },
  },
};

function cleanStr(value, maxLen = 160) {
  return String(value ?? '').trim().slice(0, maxLen);
}

function cleanId(value, fallback, seen = null) {
  const raw = String(value ?? '').trim().replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 64);
  const base = raw && /[a-zA-Z0-9]/.test(raw) ? raw : fallback;
  if (!seen) return base;
  let candidate = base;
  let seq = 2;
  while (seen.has(candidate)) {
    candidate = `${base}_${seq++}`;
  }
  seen.add(candidate);
  return candidate;
}

export function normalizeDecisionCardInput(raw, { allowedNodeIds = null, locale = 'zh-CN' } = {}) {
  const isEn = locale === 'en';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('decision_card_invalid: 参数必须是对象');
  }
  const cardType = cleanStr(raw.cardType, 32);
  if (!DECISION_CARD_TYPES.has(cardType)) {
    throw new Error(`decision_card_invalid: 不支持的 cardType「${cardType}」`);
  }
  const title = cleanStr(raw.title, 80);
  if (!title) {
    throw new Error('decision_card_invalid: title 必填');
  }
  const summary = cleanStr(raw.summary, 220);
  const base = { cardType, title, ...(summary ? { summary } : {}) };

  if (cardType === 'question') {
    const rawQs = Array.isArray(raw.questions) ? raw.questions.slice(0, 4) : [];
    if (rawQs.length === 0) {
      throw new Error('decision_card_invalid: question 卡片至少需要 1 道题');
    }
    const seenQIds = new Set();
    const questions = rawQs.map((q, qIdx) => {
      const prompt = cleanStr(q?.prompt, 160);
      if (!prompt) throw new Error(`decision_card_invalid: 第 ${qIdx + 1} 题缺少 prompt`);
      const rawOpts = Array.isArray(q?.options) ? q.options.slice(0, 6) : [];
      if (rawOpts.length < 2) throw new Error(`decision_card_invalid: 第 ${qIdx + 1} 题至少需要 2 个选项`);
      const seenOptIds = new Set();
      const options = rawOpts.map((opt, oIdx) => {
        const label = cleanStr(opt?.label, 80);
        if (!label) throw new Error(`decision_card_invalid: 第 ${qIdx + 1} 题选项 ${oIdx + 1} 缺少 label`);
        const description = cleanStr(opt?.description, 140);
        return {
          id: cleanId(opt?.id, `opt_${oIdx + 1}`, seenOptIds),
          label,
          ...(description ? { description } : {}),
          ...(opt?.recommended === true ? { recommended: true } : {}),
        };
      });
      return {
        id: cleanId(q?.id, `q_${qIdx + 1}`, seenQIds),
        prompt,
        multiSelect: q?.multiSelect === true,
        options,
      };
    });
    return { ...base, questions };
  }

  if (cardType === 'asset_input') {
    const mediaKind = ['image', 'video', 'audio', 'any'].includes(raw.mediaKind) ? raw.mediaKind : 'any';
    const minCount = Number.isFinite(raw.minCount) ? Math.max(1, Math.min(8, Math.floor(raw.minCount))) : 1;
    const maxCount = Number.isFinite(raw.maxCount) ? Math.max(minCount, Math.min(8, Math.floor(raw.maxCount))) : Math.max(minCount, 4);
    const allowAiFallback = raw.allowAiFallback !== false;
    const fallbackLabel = cleanStr(raw.fallbackLabel, 60) || (isEn ? "I don't have assets yet — let AI generate them" : '我暂时没有素材，先让 AI 帮我生成');
    return { ...base, mediaKind, minCount, maxCount, allowAiFallback, fallbackLabel };
  }

  if (cardType === 'media_pick' || cardType === 'media_compare') {
    const maxItems = cardType === 'media_compare' ? 4 : 8;
    const minItems = cardType === 'media_compare' ? 2 : 1;
    const rawItems = Array.isArray(raw.items) ? raw.items.slice(0, maxItems) : [];
    if (rawItems.length < minItems) {
      throw new Error(`decision_card_invalid: ${cardType} 至少需要 ${minItems} 个候选节点`);
    }
    const seenItemIds = new Set();
    const items = rawItems.map((item, idx) => {
      const nodeId = cleanStr(item?.nodeId, 128);
      if (!nodeId) throw new Error(`decision_card_invalid: 第 ${idx + 1} 个候选项缺少 nodeId`);
      if (!allowedNodeIds || !allowedNodeIds.has(nodeId)) {
        throw new Error(`decision_card_scope_denied: 节点 ${nodeId} 不属于当前画布`);
      }
      const label = cleanStr(item?.label, 80) || (isEn ? `Candidate ${idx + 1}` : `候选 ${idx + 1}`);
      const caption = cleanStr(item?.caption, 140);
      return {
        id: cleanId(item?.id, `item_${idx + 1}`, seenItemIds),
        nodeId,
        label,
        ...(caption ? { caption } : {}),
        ...(item?.recommended === true ? { recommended: true } : {}),
      };
    });
    if (cardType === 'media_pick') {
      const selectionMode = raw.selectionMode === 'multi' ? 'multi' : 'single';
      const minSelect = Number.isFinite(raw.minSelect) ? Math.max(1, Math.min(items.length, Math.floor(raw.minSelect))) : 1;
      const maxSelect = selectionMode === 'single'
        ? 1
        : (Number.isFinite(raw.maxSelect) ? Math.max(minSelect, Math.min(items.length, Math.floor(raw.maxSelect))) : items.length);
      return { ...base, selectionMode, minSelect, maxSelect, items };
    }
    const issueTags = Array.isArray(raw.issueTags)
      ? raw.issueTags.map((tag) => cleanStr(tag, 32)).filter(Boolean).slice(0, 8)
      : (isEn
        ? ['Character drift', 'Framing off', 'Style mismatch', 'Lip-sync / audio issue']
        : ['人物走形', '构图偏了', '风格不一致', '口型/声音问题']);
    return { ...base, items, issueTags };
  }

  if (cardType === 'interactive_widget') {
    const rawHtml = typeof raw.widgetHtml === 'string' ? raw.widgetHtml.trim() : '';
    if (!rawHtml) {
      throw new Error('decision_card_invalid: interactive_widget 缺少 widgetHtml');
    }
    if (Buffer.byteLength(rawHtml, 'utf8') > MAX_WIDGET_HTML_BYTES) {
      throw new Error(`decision_card_invalid: widgetHtml 不能超过 ${MAX_WIDGET_HTML_BYTES} 字节`);
    }
    // Reject HTML that contains nothing outside <meta>/<base>/<link> tags; full DOM sanitization + dual-layer CSP run in host frame.
    const visibleCheck = rawHtml.replace(/<(?:meta|base|link)\b[^>]*>/gi, '').trim();
    if (!visibleCheck) {
      throw new Error('decision_card_invalid: widgetHtml 缺少有效展示内容');
    }
    const widgetHtml = rawHtml;
    let widgetInitialState;
    if (raw.widgetInitialState !== undefined && raw.widgetInitialState !== null) {
      if (typeof raw.widgetInitialState !== 'object' || Array.isArray(raw.widgetInitialState)) {
        throw new Error('decision_card_invalid: widgetInitialState 必须是 JSON 对象');
      }
      const serialized = JSON.stringify(raw.widgetInitialState);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_WIDGET_STATE_BYTES) {
        throw new Error(`decision_card_invalid: widgetInitialState 不能超过 ${MAX_WIDGET_STATE_BYTES} 字节`);
      }
      widgetInitialState = JSON.parse(serialized);
    }
    const widgetHeight = Number.isFinite(raw.widgetHeight)
      ? Math.max(MIN_WIDGET_HEIGHT, Math.min(MAX_WIDGET_HEIGHT, Math.round(raw.widgetHeight)))
      : DEFAULT_WIDGET_HEIGHT;
    return {
      ...base,
      widgetHtml,
      ...(widgetInitialState !== undefined ? { widgetInitialState } : {}),
      widgetHeight,
    };
  }

  // plan_choice
  const rawOptions = Array.isArray(raw.options) ? raw.options.slice(0, 4) : [];
  if (rawOptions.length < 2) {
    throw new Error('decision_card_invalid: plan_choice 至少需要 2 个方案');
  }
  const seenPlanIds = new Set();
  const options = rawOptions.map((opt, idx) => {
    const optTitle = cleanStr(opt?.title, 80);
    const description = cleanStr(opt?.description, 220);
    if (!optTitle || !description) {
      throw new Error(`decision_card_invalid: 第 ${idx + 1} 个方案缺少 title 或 description`);
    }
    const estimateText = cleanStr(opt?.estimateText, 60);
    const badge = cleanStr(opt?.badge, 24);
    return {
      id: cleanId(opt?.id, `plan_${idx + 1}`, seenPlanIds),
      title: optTitle,
      description,
      ...(estimateText ? { estimateText } : {}),
      ...(badge ? { badge } : {}),
      ...(opt?.recommended === true ? { recommended: true } : {}),
    };
  });
  return { ...base, options };
}

export function formatDecisionCardSummary(card, submission, locale = 'zh-CN') {
  const isEn = locale === 'en';
  if (!submission || submission.action === 'cancel') {
    return isEn
      ? 'User skipped this decision card and prefers to continue in chat.'
      : '用户跳过了这张决策卡，希望直接通过对话继续沟通。';
  }
  const parts = [];
  if (card.cardType === 'question' && submission.answers && typeof submission.answers === 'object') {
    for (const q of card.questions || []) {
      const ans = submission.answers[q.id];
      if (!ans) continue;
      const labels = (Array.isArray(ans.selectedIds) ? ans.selectedIds : [])
        .map((id) => q.options?.find((o) => o.id === id)?.label || id);
      if (ans.customText) labels.push(isEn ? `Other: ${ans.customText}` : `其他：${ans.customText}`);
      if (labels.length > 0) parts.push(`${q.prompt} → ${labels.join(isEn ? ', ' : '、')}`);
    }
  } else if (card.cardType === 'asset_input') {
    if (submission.source === 'ai_fallback') {
      parts.push(isEn
        ? `User chose: ${card.fallbackLabel || 'Let AI generate fallback assets'}`
        : `用户选择：${card.fallbackLabel || '先让 AI 生成替代素材'}`);
    } else {
      const count = (submission.nodeIds?.length || 0) + (submission.assetIds?.length || 0) + (submission.attachments?.length || 0);
      parts.push(isEn
        ? `User provided ${Math.max(1, count)} asset(s) (source: ${submission.source || 'upload'})`
        : `用户已提供 ${Math.max(1, count)} 份素材（来源：${submission.source || 'upload'}）`);
    }
  } else if (card.cardType === 'media_pick') {
    const selected = (Array.isArray(submission.selectedIds) ? submission.selectedIds : [])
      .map((id) => card.items?.find((it) => it.id === id)?.label || id);
    if (selected.length > 0) parts.push(isEn ? `Selected: ${selected.join(', ')}` : `选中：${selected.join('、')}`);
  } else if (card.cardType === 'media_compare') {
    if (submission.verdict === 'rework') {
      const tags = Array.isArray(submission.issueTags) && submission.issueTags.length > 0
        ? (isEn ? ` (issues: ${submission.issueTags.join(', ')})` : `（问题：${submission.issueTags.join('、')}）`)
        : '';
      parts.push(isEn ? `Verdict: rework needed${tags}` : `结论：需要局部返工${tags}`);
    } else {
      const picked = card.items?.find((it) => it.id === submission.pickedId);
      parts.push(isEn
        ? `Picked: ${picked?.label || submission.pickedId || 'selected version'}`
        : `采用：${picked?.label || submission.pickedId || '已选版本'}`);
    }
  } else if (card.cardType === 'plan_choice') {
    const picked = card.options?.find((o) => o.id === submission.optionId);
    parts.push(isEn
      ? `Selected plan: ${picked?.title || submission.optionId || 'selected option'}`
      : `拍板方案：${picked?.title || submission.optionId || '已选方案'}`);
  } else if (card.cardType === 'interactive_widget') {
    if (typeof submission.widgetError === 'string' && submission.widgetError.trim()) {
      parts.push(isEn
        ? `Widget runtime error (please fix and re-send): ${cleanStr(submission.widgetError, 240)}`
        : `互动小工具运行报错（请修复后重新生成）：${cleanStr(submission.widgetError, 240)}`);
    } else {
      const wSummary = typeof submission.widgetSummary === 'string' ? cleanStr(submission.widgetSummary, 240) : '';
      if (wSummary) {
        parts.push(wSummary);
      } else if (submission.widgetData !== undefined) {
        const preview = cleanStr(JSON.stringify(submission.widgetData), 240);
        parts.push(isEn ? `Widget result: ${preview}` : `小工具提交结果：${preview}`);
      }
    }
  }
  if (submission.note) parts.push(isEn ? `Note: ${submission.note}` : `补充说明：${submission.note}`);
  return parts.join(isEn ? '; ' : '；') || (isEn ? 'User submitted selection.' : '用户已提交选择。');
}

export function createDecisionCardHostTool({
  entry,
  readCanvas = null,
  sleepMs = DEFAULT_DECISION_CARD_SLEEP_MS,
}) {
  return {
    name: DECISION_CARD_TOOL_NAME,
    label: 'assistant.decision_card',
    readOnly: true,
    replay: 'safe',
    description: '弹出交互决策卡让用户快速拍板（question/asset_input/media_pick/media_compare/plan_choice/interactive_widget 离线沙盒小工具）。优先前5类，仅需定制算表/矩阵/滑块时用 interactive_widget；不替代付费审批。',
    parameters: DECISION_CARD_PARAMETERS,
    execute: async (toolCallId, rawArgs, _signal, helpers) => {
      const api = helpers?.durableApi;
      const context = helpers?.durableContext;
      const turnId = String(entry?.turn?.turnId || '').trim();
      const memoKey = `beeftv.decision_card:${turnId}:${toolCallId}`;

      const existingCard = typeof api?.memo === 'function'
        ? await api.memo(memoKey, context)
        : undefined;

      if (existingCard?.cardId) {
        const signalState = typeof api?.readSignal === 'function'
          ? await api.readSignal(DecisionCardSubmitted, existingCard.cardId, context)
          : undefined;
        if (signalState) {
          if (typeof api?.details === 'function') {
            await api.details({ beeftvDecisionCard: null }, context).catch(() => {});
          }
          if (signalState.kind === 'expired') {
            const turnLocale = entry?.turn?.locale || 'zh-CN';
            return {
              content: [{ type: 'text', text: JSON.stringify({ cardId: existingCard.cardId, action: 'expired', summary: turnLocale === 'en' ? 'Decision card timed out; please ask the user whether to continue.' : '决策卡等待超时，请询问用户是否继续。' }) }],
            };
          }
          const submission = signalState.kind === 'value' && signalState.value && typeof signalState.value === 'object'
            ? signalState.value
            : { action: 'cancel' };
          const summaryText = formatDecisionCardSummary(existingCard, submission, entry?.turn?.locale || 'zh-CN');
          if (entry?.turn) {
            if (!Array.isArray(entry.turn.resolvedDecisionCards)) entry.turn.resolvedDecisionCards = [];
            entry.turn.resolvedDecisionCards.push({
              cardId: existingCard.cardId,
              cardType: existingCard.cardType,
              title: existingCard.title,
              action: submission.action === 'cancel' ? 'cancel' : 'submit',
              summary: summaryText,
              resolvedAt: new Date().toISOString(),
            });
          }
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                cardId: existingCard.cardId,
                cardType: existingCard.cardType,
                action: submission.action === 'cancel' ? 'cancel' : 'submit',
                summary: summaryText,
                submission,
              }),
            }],
          };
        }

        // Re-entered after crash/restart without signal yet -> keep parking on the same cardId.
        if (typeof api?.details === 'function') {
          await api.details({ beeftvDecisionCard: existingCard }, context).catch(() => {});
        }
        return {
          kind: 'sleep',
          signals: [DecisionCardSubmitted.key(existingCard.cardId)],
          until: (typeof api?.now === 'function' ? api.now() : Date.now()) + sleepMs,
        };
      }

      // Fresh invocation: validate schema and fail-closed canvas node ownership.
      let allowedNodeIds = null;
      if (rawArgs?.cardType === 'media_pick' || rawArgs?.cardType === 'media_compare') {
        if (typeof readCanvas !== 'function') {
          throw new Error('decision_card_canvas_unavailable: 无法读取当前画布节点以校验候选项');
        }
        const canvas = await readCanvas(entry, undefined, turnId).catch(() => null);
        if (!Array.isArray(canvas?.nodes)) {
          throw new Error('decision_card_canvas_unavailable: 无法读取当前画布节点以校验候选项');
        }
        allowedNodeIds = new Set(canvas.nodes.map((n) => String(n?.id || '').trim()).filter(Boolean));
      }
      const normalized = normalizeDecisionCardInput(rawArgs, { allowedNodeIds, locale: entry?.turn?.locale || 'zh-CN' });
      const cardId = `dc_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const cardMeta = {
        ...normalized,
        cardId,
        canvasId: String(entry?.canvasId || ''),
        sessionId: String(entry?.sessionId || ''),
        turnId,
        toolCallId: String(toolCallId || ''),
        durableTaskId: Number(api?.taskId || 0),
        createdAt: new Date().toISOString(),
      };
      if (typeof api?.memo === 'function') {
        await api.memo(memoKey, cardMeta, context);
      }
      if (typeof api?.details === 'function') {
        await api.details({ beeftvDecisionCard: cardMeta }, context);
      }
      return {
        kind: 'sleep',
        signals: [DecisionCardSubmitted.key(cardId)],
        until: (typeof api?.now === 'function' ? api.now() : Date.now()) + sleepMs,
      };
    },
  };
}
