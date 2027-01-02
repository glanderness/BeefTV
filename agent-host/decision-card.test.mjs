import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DECISION_CARD_TOOL_NAME,
  createDecisionCardHostTool,
  formatDecisionCardSummary,
  normalizeDecisionCardInput,
} from './decision-card.mjs';
import {
  DECISION_CARD_SUBMITTED_SIGNAL,
  DecisionCardSubmitted,
  resolveSignalToken,
} from './durable-signals.mjs';
import {
  durableLifecycleState,
  durableStreamEvents,
  extractParkedToolMeta,
  projectPendingDecisionCard,
} from './durable-turn-projection.mjs';

test('DecisionCardSubmitted signal is statically registered', () => {
  assert.equal(resolveSignalToken(DECISION_CARD_SUBMITTED_SIGNAL), DecisionCardSubmitted);
});

test('normalizeDecisionCardInput validates all 5 card types and rejects out-of-canvas nodeIds', () => {
  const q = normalizeDecisionCardInput({
    cardType: 'question',
    title: '开拍前确认 2 个方向',
    questions: [
      { id: 'ratio', prompt: '画幅比例', options: [{ id: '9_16', label: '9:16 竖屏', recommended: true }, { id: '16_9', label: '16:9 横屏' }] },
    ],
  });
  assert.equal(q.cardType, 'question');
  assert.equal(q.questions.length, 1);

  const asset = normalizeDecisionCardInput({
    cardType: 'asset_input',
    title: '请提供主角参考图',
    mediaKind: 'image',
    allowAiFallback: true,
    fallbackLabel: '先帮我生成定妆图',
  });
  assert.equal(asset.mediaKind, 'image');
  assert.equal(asset.allowAiFallback, true);

  const pick = normalizeDecisionCardInput({
    cardType: 'media_pick',
    title: '挑选主角定妆方案',
    selectionMode: 'single',
    items: [{ id: 'a', nodeId: 'n1', label: '方案 A', recommended: true }, { id: 'b', nodeId: 'n2', label: '方案 B' }],
  }, { allowedNodeIds: new Set(['n1', 'n2']) });
  assert.equal(pick.items.length, 2);

  assert.throws(() => normalizeDecisionCardInput({
    cardType: 'media_pick',
    title: '越权测试',
    items: [{ id: 'a', nodeId: 'foreign_node', label: '越权节点' }],
  }, { allowedNodeIds: new Set(['n1']) }), /decision_card_scope_denied/);

  const cmp = normalizeDecisionCardInput({
    cardType: 'media_compare',
    title: '初版 vs 重绘对比',
    items: [{ id: 'v1', nodeId: 'n1', label: '初版' }, { id: 'v2', nodeId: 'n2', label: '重绘版' }],
  }, { allowedNodeIds: new Set(['n1', 'n2']) });
  assert.ok(cmp.issueTags.length > 0);

  const plan = normalizeDecisionCardInput({
    cardType: 'plan_choice',
    title: '选择制作档位',
    options: [
      { id: 'draft', title: '480p 快速试样', description: '先跑 3 版钩子挑最优', estimateText: '约 ¥2', recommended: true },
      { id: 'hd', title: '1080p 直出正片', description: '一步成片', estimateText: '约 ¥12' },
    ],
  });
  assert.equal(plan.options.length, 2);
});

test('createDecisionCardHostTool parks on first call and wakes up with structured summary on signal', async () => {
  const memos = new Map();
  let publishedDetails = null;
  let signalState = undefined;
  const entry = {
    canvasId: 'cv1',
    sessionId: 'durable:s1',
    turn: { turnId: 'turn_dc_1' },
  };
  const tool = createDecisionCardHostTool({
    entry,
    readCanvas: async () => ({ nodes: [{ id: 'n1' }, { id: 'n2' }] }),
    sleepMs: 60_000,
  });
  assert.equal(tool.name, DECISION_CARD_TOOL_NAME);

  const durableApi = {
    taskId: 88,
    now: () => 5000,
    memo: async (...args) => {
      if (args.length >= 3) memos.set(args[0], args[1]);
      return memos.get(args[0]);
    },
    details: async (d) => { publishedDetails = d; },
    readSignal: async () => signalState,
  };

  // 1. First call -> parks with DecisionCardSubmitted signal
  const parked = await tool.execute('call_dc_1', {
    cardType: 'plan_choice',
    title: '选择制作路线',
    options: [
      { id: 'draft', title: '480p 试样', description: '低成本先看效果', recommended: true },
      { id: 'hd', title: '1080p 正片', description: '直接出高清成片' },
    ],
  }, null, { durableApi, durableContext: {} });

  assert.equal(parked.kind, 'sleep');
  const cardId = publishedDetails?.beeftvDecisionCard?.cardId;
  assert.ok(cardId && cardId.startsWith('dc_'));
  assert.equal(parked.signals[0].key, cardId);

  // 2. Wakeup with user submission
  signalState = {
    kind: 'value',
    value: { action: 'submit', cardId, optionId: 'draft', note: '先跑试样看看' },
  };
  const res = await tool.execute('call_dc_1', {}, null, { durableApi, durableContext: {} });
  const parsed = JSON.parse(res.content[0].text);
  assert.equal(parsed.action, 'submit');
  assert.match(parsed.summary, /480p 试样/);
  assert.match(parsed.summary, /先跑试样看看/);
  assert.equal(entry.turn.resolvedDecisionCards.length, 1);
  assert.equal(publishedDetails.beeftvDecisionCard, null);
});

test('projection extracts beeftvDecisionCard and emits decision_card_required + lifecycle', () => {
  const slot = {
    callId: 'c_dc',
    name: DECISION_CARD_TOOL_NAME,
    taskId: 77,
    status: 'sleeping',
    details: {
      beeftvDecisionCard: {
        cardId: 'dc_123',
        cardType: 'question',
        title: '确认风格',
      },
    },
  };
  const meta = extractParkedToolMeta(slot);
  assert.equal(meta.decisionCard.cardId, 'dc_123');
  const projected = projectPendingDecisionCard(meta);
  assert.equal(projected.durableTaskId, 77);
  const events = durableStreamEvents({ type: 'tool_parked', ...meta });
  assert.ok(events.some((ev) => ev.type === 'decision_card_required' && ev.card?.cardId === 'dc_123'));
  const life = durableLifecycleState(null, { type: 'tool_parked', ...meta });
  assert.equal(life.phase, 'decision_card');
  assert.equal(life.cardId, 'dc_123');

  const summary = formatDecisionCardSummary(
    { cardType: 'media_compare', items: [{ id: 'v1', label: '初版' }, { id: 'v2', label: '重绘版' }] },
    { action: 'submit', verdict: 'rework', issueTags: ['人物走形', '构图偏了'], note: '脸部再靠近参考图' },
  );
  assert.match(summary, /局部返工/);
  assert.match(summary, /人物走形/);
});

test('cleanId deduplicates Chinese and duplicate IDs and media_pick fails closed when readCanvas fails', async () => {
  const q = normalizeDecisionCardInput({
    cardType: 'question',
    title: '中文 ID 去重测试',
    questions: [
      { id: '画幅', prompt: '画幅', options: [{ id: '竖屏', label: '竖屏' }, { id: '横屏', label: '横屏' }] },
      { id: '风格', prompt: '风格', options: [{ id: 'dup', label: 'A' }, { id: 'dup', label: 'B' }] },
    ],
  });
  assert.notEqual(q.questions[0].id, q.questions[1].id);
  assert.notEqual(q.questions[0].options[0].id, q.questions[0].options[1].id);
  assert.notEqual(q.questions[1].options[0].id, q.questions[1].options[1].id);

  // Fail-closed: media_pick without readCanvas or failing readCanvas MUST throw
  const entry = { canvasId: 'cv1', sessionId: 'durable:s1', turn: { turnId: 't1' } };
  const tool = createDecisionCardHostTool({
    entry,
    readCanvas: async () => { throw new Error('canvas_read_error'); },
  });
  await assert.rejects(
    () => tool.execute('call_fail_closed', {
      cardType: 'media_pick',
      title: '越权兜底测试',
      items: [{ id: 'a', nodeId: 'n_any', label: '候选 A' }],
    }, null, { durableApi: { taskId: 1, now: () => 1, memo: async () => undefined }, durableContext: {} }),
    /decision_card_canvas_unavailable/,
  );
});

test('interactive_widget validates bounds, rejects meta-only HTML, and formats submit & repair summaries', async () => {
  const normalized = normalizeDecisionCardInput({
    cardType: 'interactive_widget',
    title: '分集预算滑块核算器',
    summary: '拖动滑块调整集数与画质档位',
    widgetHtml: '<div>OK</div>',
    widgetInitialState: { episodes: 10, resolution: '1080p' },
    widgetHeight: 999,
  });
  assert.equal(normalized.cardType, 'interactive_widget');
  assert.equal(normalized.widgetHeight, 640);
  assert.equal(normalized.widgetHtml, '<div>OK</div>');
  assert.deepEqual(normalized.widgetInitialState, { episodes: 10, resolution: '1080p' });

  assert.throws(() => normalizeDecisionCardInput({
    cardType: 'interactive_widget',
    title: '空 HTML',
    widgetHtml: '   ',
  }), /widgetHtml/);

  assert.throws(() => normalizeDecisionCardInput({
    cardType: 'interactive_widget',
    title: '仅 meta 标签',
    widgetHtml: '<meta http-equiv="refresh" content="0;url=https://evil.test"><base href="https://evil.test">',
  }), /widgetHtml/);

  assert.throws(() => normalizeDecisionCardInput({
    cardType: 'interactive_widget',
    title: '超大 HTML',
    widgetHtml: 'a'.repeat(50 * 1024),
  }), /widgetHtml/);

  assert.throws(() => normalizeDecisionCardInput({
    cardType: 'interactive_widget',
    title: '非法初始数据',
    widgetHtml: '<div>x</div>',
    widgetInitialState: ['not-a-plain-object'],
  }), /widgetInitialState/);

  const okSummary = formatDecisionCardSummary(
    normalized,
    { action: 'submit', widgetData: { episodes: 12, total: 96 }, widgetSummary: '12 集 · 1080p · 预估 ¥96' },
  );
  assert.match(okSummary, /12 集/);

  const repairSummary = formatDecisionCardSummary(
    normalized,
    { action: 'submit', widgetError: 'ReferenceError: foo is not defined' },
  );
  assert.match(repairSummary, /运行报错/);
  assert.match(repairSummary, /ReferenceError/);

  // Round-trip park & wakeup through createDecisionCardHostTool
  const memos = new Map();
  let publishedDetails = null;
  let signalState = undefined;
  const entry = { canvasId: 'cv_w', sessionId: 'durable:sw', turn: { turnId: 'turn_w1' } };
  const tool = createDecisionCardHostTool({ entry, sleepMs: 60_000 });
  const durableApi = {
    taskId: 91,
    now: () => 9000,
    memo: async (...args) => {
      if (args.length >= 3) memos.set(args[0], args[1]);
      return memos.get(args[0]);
    },
    details: async (d) => { publishedDetails = d; },
    readSignal: async () => signalState,
  };
  const parked = await tool.execute('call_w1', {
    cardType: 'interactive_widget',
    title: '预算试算',
    widgetHtml: '<div>Calc</div>',
    widgetInitialState: { budget: 100 },
  }, null, { durableApi, durableContext: {} });
  assert.equal(parked.kind, 'sleep');
  const cardId = publishedDetails?.beeftvDecisionCard?.cardId;
  assert.ok(cardId?.startsWith('dc_'));

  signalState = {
    kind: 'value',
    value: { action: 'submit', cardId, widgetData: { budget: 150 }, widgetSummary: '预算调至 ¥150' },
  };
  const woken = await tool.execute('call_w1', {}, null, { durableApi, durableContext: {} });
  const parsed = JSON.parse(woken.content[0].text);
  assert.equal(parsed.cardType, 'interactive_widget');
  assert.match(parsed.summary, /预算调至 ¥150/);
});
