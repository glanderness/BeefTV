// 独立剪辑师子 Agent（基于 @earendil-works/pi-durable 原生 createConversation + task ownership）。
// 仅授予只读审片/画布工具，严禁触碰任何付费生成或画布写操作，以零沉没成本偏见的干净上下文输出精剪方案。
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';

export const EDITOR_SUBAGENT_TOOL_NAMES = new Set([
  'media_overview',
  'media_check',
  'media_review',
  'canvas_get',
]);

export const EDITOR_REVIEW_PARAMETERS = {
  type: 'object',
  properties: {
    canvasId: { type: 'string', description: '目标画布 ID，省略则默认当前画布' },
    goal: { type: 'string', description: '用户原始创作目标、风格基调与期望成片时长' },
    nodeIds: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      maxItems: 12,
      description: '待精剪审片的原始毛片（视频/音频）节点 ID 列表，按叙事顺序排列',
    },
    focus: { type: 'string', description: '重点检查项，如动作重复、多段接缝、声音连贯或穿帮' },
  },
  required: ['goal', 'nodeIds'],
  additionalProperties: false,
};

export function isRootConversation(runtime, entry) {
  const rootId = entry?.root?.id ?? ROOT_CONVERSATION_ID;
  return !runtime?.conversationId || runtime.conversationId === rootId;
}

export function buildEditorInstructions(locale = 'zh-CN') {
  if (String(locale || '').trim().toLowerCase().startsWith('en')) {
    return [
      'You are an independent Film Editor & Continuity Critic inside BeefTV.',
      'You have ZERO sunk-cost attachment to the raw takes. Treat every provided video/audio node as raw dailies (NOT sacred final footage).',
      'Inspect every clip using media_overview / media_check / media_review (batch multiple tool calls in parallel per turn — e.g. 3-5 clips per turn — and always keep at least 1 final turn to write your Cut Sheet). Never fabricate timestamps or unseen defects.',
      'Deliver a concise, frame-accurate Editorial Cut Sheet containing:',
      '1) Objective Visual Defect Gate (genre-agnostic redlines — NEVER ignore or gloss over): flag any clip with floating 3D mesh/clay artifacts, disocclusion voids, unscripted phantom extra people, unmotivated costume/prop/weapon swaps within the same scene, severe face/anatomy collapse, or black frames. If an objective defect cannot be cleanly trimmed out, explicitly mark that node REJECT / REGENERATE with exact timestamps and root cause.',
      '2) Motivation-Based Pacing & Ruthless Trim EDL (exact nodeId, sourceStartMs, durationMs): judge every static/idle span strictly against the user\'s stated creative goal and genre — cut unmotivated AI warm-up dead air and repetitive action loops, while preserving intentional atmospheric pauses, dramatic build-up, or title reading time. Place segment splices on Cut-on-Action or contrasting camera angles (never mid-stillness at the same angle).',
      '3) Audio welding plan: identify a clean 3-5s ambient/room-tone slice for a loop:true + loopDurationMs bed track (via separate_audio if needed) and specify audioCrossfadeMs (100-250ms) across hard cuts.',
      '4) Regeneration verdict: fix pacing/seams by editing whenever possible to save budget, but NEVER deliver clips containing uncropped objective visual defects — return only those defective takes for targeted re-shoot.',
    ].join('\n');
  }
  return [
    '你是 BeefTV 的独立电影剪辑师兼连戏审片指导，拥有干净上下文、零创作沉没成本偏见。',
    '把传入的视频/音频节点一律视为「原始毛片（Dailies）」，绝不为了凑整时长无脑首尾硬拼。',
    '必须先用 media_overview / media_check / media_review 实看音画（单次 <=15 秒分段覆盖），**请在同一回合内并行批量审看 3–5 条毛片以节省回合数，并务必在回合上限前输出最终文字精剪指导单**，绝不编造未实见的时间戳或画面。',
    '输出一份可直接交给导演落地的精剪指导单（Editorial Cut Sheet），严格包含四项：',
    '1）客观画质硬伤门禁（跨题材通用红线，严禁敷衍放行）：逐条核查是否存在漂浮 3D 残片/白模塑料残留/黑洞断层、剧本外凭空多出的幽灵路人、同场无故换装/变兵器、严重脸崩/肢体畸变或黑屏；凡无法通过裁头去尾彻底清除的客观硬伤，必须明确标注 `REJECT / 建议重拍` 并给出精确秒段与原因；',
    '2）基于叙事动机的狠心裁剪 EDL（逐段给出 nodeId、sourceStartMs、durationMs）：对照用户原始创作目标与题材判断每段静止/留白是否有动机——果断裁掉无动机的 AI 起手发呆与原地重复循环废戏，同时保留刻意设计的氛围停顿、蓄力张力或字幕阅读时间；跨段接缝优先落在「动作发力点 / 静动反差硬切 / 换景别切点」，严禁在同机位静态定格处硬拼；',
    '3）跨缝声音焊合方案：从毛片中挑一段 3–5 秒纯净环境底噪（雨声/风声/室内底噪）给出 sourceStartMs 与 loopDurationMs，供时间线用 loop:true 铺底，并在硬切视频片段上标明 audioCrossfadeMs（100–250ms）；',
    '4）是否需要重拍判定：纯节奏与接缝问题坚决靠剪辑修顺省钱；但只要存在剪不掉的客观画质硬伤（漂浮 3D 残片、幽灵路人、脸崩、严重服装/兵器跳变、黑屏），必须退回导演定向重拍该片段，绝不带伤交付。',
  ].join('\n');
}

function extractAssistantText(contextView) {
  const entries = contextView?.entries || [];
  const contributions = contextView?.contributions || [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const msgs = contributions[i] || entries[i]?.model || [];
    for (let j = msgs.length - 1; j >= 0; j -= 1) {
      const msg = msgs[j];
      if (msg?.role !== 'assistant' || msg?.stopReason === 'toolUse') continue;
      const parts = Array.isArray(msg.content) ? msg.content : [];
      const text = parts
        .filter((p) => p?.type === 'text' && typeof p.text === 'string' && p.text.trim())
        .map((p) => p.text.trim())
        .join('\n');
      if (text) return text;
    }
  }
  return '';
}

export function createEditorReviewHostTool({ entry, getEditorTools, getEditorExtensions }) {
  return {
    name: 'studio_editor_review',
    label: 'studio.editor.review',
    category: 'timeline',
    readOnly: true,
    replay: 'safe',
    description: '唤起干净上下文的独立剪辑师子 Agent（仅只读审片，不消耗生图/生视频额度），实看原始毛片并输出精剪裁剪表、切点优化与跨缝音频铺底方案。',
    parameters: EDITOR_REVIEW_PARAMETERS,
    execute: async (toolCallId, args, _signal, extras = {}) => {
      const started = Date.now();
      const canvasId = String(args?.canvasId || entry.canvasId || '').trim();
      const goal = String(args?.goal || '').trim();
      const nodeIds = Array.isArray(args?.nodeIds)
        ? args.nodeIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      const focus = String(args?.focus || '').trim();
      if (!canvasId || !goal || nodeIds.length === 0) {
        const err = Object.assign(new Error('studio_editor_review 需要有效的 canvasId、goal 与至少 1 个 nodeId'), { reason: 'invalid_params' });
        throw err;
      }
      const { durableApi, durableContext } = extras;
      if (!entry.harness || !entry.root || !durableApi || !durableContext) {
        const err = Object.assign(new Error('独立剪辑师子会话仅在 Durable 会话上下文中可用'), { reason: 'editor_subagent_unavailable' });
        throw err;
      }

      const rootAgent = await entry.root.agent(durableContext);
      const editorTools = (typeof getEditorTools === 'function' ? getEditorTools() : [])
        .filter((tool) => tool && EDITOR_SUBAGENT_TOOL_NAMES.has(tool.name));
      if (editorTools.length === 0) {
        const err = Object.assign(new Error('独立剪辑师所需的只读审片工具不可用'), { reason: 'editor_tools_unavailable' });
        throw err;
      }
      const editorExtensions = (typeof getEditorExtensions === 'function' ? getEditorExtensions(editorTools) : [])
        .filter(Boolean);
      const locale = entry.turn?.locale || entry.sessionLocale || 'zh-CN';
      const isEn = String(locale).trim().toLowerCase().startsWith('en');
      const editorThinking = rootAgent?.thinkingLevel === 'off' ? 'off' : 'low';

      const editorMaxTurns = Math.min(18, Math.max(8, nodeIds.length + 4));

      const child = await entry.harness.createConversation({
        ownership: { kind: 'task', taskId: durableApi.taskId },
        agent: {
          ...(rootAgent?.model ? { model: rootAgent.model } : {}),
          thinkingLevel: editorThinking,
          extensions: editorExtensions,
          tools: editorTools,
          modelTools: editorTools,
          instructions: buildEditorInstructions(locale),
          maxTurns: editorMaxTurns,
        },
      }, durableContext);

      const brief = isEn
        ? [
            `Canvas ID: ${canvasId}`,
            `Creative Goal: ${goal}`,
            `Raw Dailies Node IDs (in order): ${nodeIds.join(', ')}`,
            focus ? `Review Focus: ${focus}` : '',
            'Inspect each node using media_overview / media_check, then output your frame-accurate Editorial Cut Sheet.',
          ].filter(Boolean).join('\n')
        : [
            `画布 ID：${canvasId}`,
            `创作目标：${goal}`,
            `待精剪毛片节点（按序）：${nodeIds.join('、')}`,
            focus ? `重点关注：${focus}` : '',
            '请先用 media_overview / media_check 实际查看并听取每段毛片，再输出可直接落地的精剪指导单（含裁剪毫秒区间、动作切点与跨缝环境音铺底方案）。',
          ].filter(Boolean).join('\n');

      const submission = await child.submit({ type: 'input', content: brief }, durableContext);
      const settled = await submission.wait(durableContext);
      const settledStatus = settled?.status || 'unanswered';
      if (settledStatus !== 'done') {
        const reason = String(settled?.reason || 'editor_review_incomplete');
        const detail = String(settled?.detail || '').trim();
        const errText = isEn
          ? `Independent editor review did not complete (${settledStatus}: ${reason}${detail ? ` - ${detail}` : ''}).`
          : `独立剪辑师审片未正常完成（${settledStatus}: ${reason}${detail ? ` - ${detail}` : ''}）。`;
        entry.log.push({
          toolCallId: toolCallId || null,
          tool: 'studio.editor.review',
          args: { canvasId, nodeIds, focus },
          isError: true,
          error: reason,
          ms: Date.now() - started,
        });
        return {
          isError: true,
          content: [{ type: 'text', text: errText }],
          details: {
            editorConversationId: child.id,
            canvasId,
            nodeIds,
            settledStatus,
            reason,
          },
        };
      }

      const view = await child.context(durableContext);
      const reportText = extractAssistantText(view) || (isEn
        ? 'Independent editor review finished without a final cut sheet.'
        : '独立剪辑师审片已完成，但未输出最终精剪指导单。');

      entry.log.push({
        toolCallId: toolCallId || null,
        tool: 'studio.editor.review',
        args: { canvasId, nodeIds, focus },
        isError: false,
        ms: Date.now() - started,
      });

      return {
        content: [{ type: 'text', text: reportText }],
        details: {
          editorConversationId: child.id,
          canvasId,
          nodeIds,
          settledStatus,
        },
      };
    },
  };
}
