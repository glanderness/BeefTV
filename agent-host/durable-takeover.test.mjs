import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTakeoverResumeBlockMessage,
  buildTakeoverSteerMessage,
  createDurableTakeoverExtension,
  projectTakeoverFromDoc,
} from './durable-takeover.mjs';
import {
  TakeoverStateDoc,
  USER_TAKEOVER_RESUMED_SIGNAL,
  UserTakeoverResumed,
  resolveSignalToken,
} from './durable-signals.mjs';
import {
  durableLifecycleState,
  durableStreamEvents,
  extractParkedToolMeta,
  projectPendingTakeover,
} from './durable-turn-projection.mjs';

test('UserTakeoverResumed signal is statically registered in SIGNAL_TOKENS', () => {
  assert.equal(resolveSignalToken(USER_TAKEOVER_RESUMED_SIGNAL), UserTakeoverResumed);
});

test('buildTakeoverResumeBlockMessage includes diff, userNote, and 1-sentence confirmation prompt', () => {
  const msg = buildTakeoverResumeBlockMessage(
    {
      diffSummary: '修改了 1 个节点：「镜2首帧」（提示词）',
      userNote: '后面的镜头都按雨夜霓虹风来',
    },
    { name: 'canvas_node_update' },
  );
  assert.match(msg, /canvas_node_update/);
  assert.match(msg, /镜2首帧/);
  assert.match(msg, /雨夜霓虹风/);
  assert.match(msg, /1 句简短大白话/);
});

test('buildTakeoverSteerMessage includes diff and userNote', () => {
  const msg = buildTakeoverSteerMessage({
    diffSummary: '新增了 1 个节点：「主角锚点」',
    userNote: '用这张新图当主角',
  });
  assert.match(msg, /主角锚点/);
  assert.match(msg, /用这张新图当主角/);
});

test('createDurableTakeoverExtension parks beforeTool when takeover active, skips stale write on canvasChanged, and allows when unchanged', async () => {
  const state = {
    takeover: {
      active: true,
      takeoverId: 'to_test_1',
      turnId: 'turn_1',
      trigger: 'manual',
      triggerNodeId: '',
      triggerNodeTitle: '',
      requestedAt: '2026-12-30T00:00:00Z',
      revisionBefore: 5,
      parkedToolCallId: '',
      parkedToolName: '',
      durableTaskId: 0,
    },
    signal: undefined,
    live: { tools: [{ taskId: 42, callId: 'call_1', name: 'canvas_node_update', status: 'running', details: {} }], nestedTools: [] },
  };
  const entry = {
    canvasId: 'c1',
    sessionId: 'durable:s1',
    turn: { turnId: 'turn_1' },
    generation: {},
    root: {
      id: 'conv_1',
      commit: async (fn) => fn({
        doc: async (docDef) => {
          if (docDef === TakeoverStateDoc) return state.takeover;
          return {};
        },
      }),
    },
  };
  const ext = createDurableTakeoverExtension({ entry, takeoverSleepMs: 60_000 });
  const beforeTool = ext.hooks[0].handlers.beforeTool;
  const runtime = {
    conversationId: 'conv_1',
    taskId: 42,
    now: () => 1000,
    snapshot: async (docDef) => (docDef === TakeoverStateDoc ? { ...state.takeover } : null),
    readSignal: async () => state.signal,
    commit: async (fn) => fn({
      doc: async () => state.live,
    }),
  };

  // 1. First entry while takeover is active -> parks with UserTakeoverResumed signal
  const parked = await beforeTool({ id: 'call_1', name: 'canvas_node_update' }, runtime, {});
  assert.ok(parked?.sleep, 'expected beforeTool to sleep while takeover is active');
  assert.equal(parked.sleep.signals[0].key, 'to_test_1');
  assert.equal(state.takeover.parkedToolCallId, 'call_1');
  assert.equal(state.live.tools[0].details.beeftvTakeover.takeoverId, 'to_test_1');

  // 2. Resume with canvasChanged=true -> blocks stale write with diff + note (anti-overwrite!)
  state.signal = {
    kind: 'value',
    value: {
      action: 'resume',
      takeoverId: 'to_test_1',
      canvasChanged: true,
      diffSummary: '修改了 1 个节点：「镜2」（提示词）',
      userNote: '按这个方向继续',
    },
  };
  const resumedChanged = await beforeTool({ id: 'call_1', name: 'canvas_node_update' }, runtime, {});
  assert.ok(typeof resumedChanged?.block === 'string' && resumedChanged.block.includes('镜2'));
  assert.equal(state.takeover.active, false);
  assert.equal(state.live.tools[0].details.beeftvTakeover, undefined);

  // 3. New takeover resumed with NO changes -> returns undefined so original tool runs seamlessly
  state.takeover.active = true;
  state.takeover.takeoverId = 'to_test_2';
  state.signal = {
    kind: 'value',
    value: { action: 'resume', takeoverId: 'to_test_2', canvasChanged: false, diffSummary: '', userNote: '' },
  };
  const resumedClean = await beforeTool({ id: 'call_2', name: 'canvas_node_update' }, runtime, {});
  assert.equal(resumedClean, undefined);
  assert.equal(state.takeover.active, false);
});

test('projection extracts beeftvTakeover from parked LiveDoc slot and emits takeover lifecycle', () => {
  const slot = {
    callId: 'c1',
    name: 'canvas_nodes_configure',
    taskId: 99,
    status: 'sleeping',
    details: {
      beeftvTakeover: {
        takeoverId: 'to_abc',
        trigger: 'auto_edit',
        triggerNodeId: 'n2',
        triggerNodeTitle: '镜2',
      },
    },
  };
  const meta = extractParkedToolMeta(slot);
  assert.equal(meta.takeover.takeoverId, 'to_abc');
  const projected = projectPendingTakeover(meta);
  assert.equal(projected.parked, true);
  assert.equal(projected.durableTaskId, 99);

  const events = durableStreamEvents({ type: 'tool_parked', ...meta });
  assert.ok(events.some((ev) => ev.type === 'takeover_state' && ev.takeover?.takeoverId === 'to_abc'));

  const life = durableLifecycleState(null, { type: 'tool_parked', ...meta });
  assert.equal(life.phase, 'takeover');
  assert.equal(life.takeoverId, 'to_abc');

  const fromDoc = projectTakeoverFromDoc({ active: true, takeoverId: 'to_xyz', trigger: 'manual' }, { canvasId: 'cv1', sessionId: 's1' });
  assert.equal(fromDoc.takeoverId, 'to_xyz');
  assert.equal(fromDoc.parked, false);
});

test('parallel tool calls all respect anti-overwrite block after first tool clears active, and race window never sleeps', async () => {
  const memos = new Map();
  const state = {
    takeover: {
      active: true,
      takeoverId: 'to_parallel_1',
      turnId: 'turn_p',
      trigger: 'manual',
      triggerNodeId: '',
      triggerNodeTitle: '',
      requestedAt: '2026-12-30T00:00:00Z',
      revisionBefore: 10,
      parkedToolCallId: '',
      parkedToolName: '',
      durableTaskId: 0,
      resolvedTakeoverId: '',
      resolvedPayload: null,
    },
    signal: undefined,
    live: {
      tools: [
        { taskId: 101, callId: 'call_a', name: 'canvas_node_update', status: 'running', details: {} },
        { taskId: 102, callId: 'call_b', name: 'canvas_nodes_configure', status: 'running', details: {} },
      ],
      nestedTools: [],
    },
  };
  const entry = {
    canvasId: 'c1',
    sessionId: 'durable:s1',
    turn: { turnId: 'turn_p' },
    generation: {},
    root: {
      id: 'conv_p',
      commit: async (fn) => fn({
        doc: async (docDef) => (docDef === TakeoverStateDoc ? state.takeover : {}),
      }),
    },
  };
  const ext = createDurableTakeoverExtension({ entry, takeoverSleepMs: 60_000 });
  const beforeTool = ext.hooks[0].handlers.beforeTool;
  const makeRuntime = (taskId) => ({
    conversationId: 'conv_p',
    taskId,
    now: () => 2000,
    memo: async (...args) => {
      const k = args[0];
      if (args.length >= 3) memos.set(k, args[1]);
      return memos.get(k);
    },
    snapshot: async (docDef) => (docDef === TakeoverStateDoc ? { ...state.takeover } : null),
    readSignal: async () => state.signal,
    commit: async (fn) => fn({ doc: async () => state.live }),
  });

  // Both parallel tools park under the same takeoverId
  const pA = await beforeTool({ id: 'call_a', name: 'canvas_node_update' }, makeRuntime(101), {});
  const pB = await beforeTool({ id: 'call_b', name: 'canvas_nodes_configure' }, makeRuntime(102), {});
  assert.ok(pA?.sleep && pB?.sleep);

  // Handback arrives with canvasChanged=true
  state.signal = {
    kind: 'value',
    value: { action: 'resume', takeoverId: 'to_parallel_1', canvasChanged: true, diffSummary: '修改了 1 个节点：「镜2」', userNote: '' },
  };
  // First tool wakes up, clears active, and blocks
  const resA = await beforeTool({ id: 'call_a', name: 'canvas_node_update' }, makeRuntime(101), {});
  assert.ok(typeof resA?.block === 'string' && resA.block.includes('镜2'));
  assert.equal(state.takeover.active, false);

  // Second parallel tool wakes up AFTER active is false — MUST STILL BLOCK (no overwrite!)
  const resB = await beforeTool({ id: 'call_b', name: 'canvas_nodes_configure' }, makeRuntime(102), {});
  assert.ok(typeof resB?.block === 'string' && resB.block.includes('镜2'));
});
