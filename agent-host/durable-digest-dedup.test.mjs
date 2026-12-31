import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import { createDurableSessionStore } from './durable-session-owner.mjs';
import { closeSharedPhotonImages } from './durable-approval.mjs';
import { collectTurnEffects, newTurnAccumulator, resetTurnAccumulator } from './canvas-turn.mjs';
import { canvasWriteView } from './canvas-write-view.mjs';

afterAll(async () => {
  await closeSharedPhotonImages();
});

function makeScriptedModels(turnResponder) {
  const models = createModels();
  const seenRequests = [];
  const runStream = (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    (async () => {
      const idx = seenRequests.length;
      const clonedMessages = JSON.parse(JSON.stringify(context.messages || []));
      seenRequests.push({ model, messages: clonedMessages, options });
      const plan = await turnResponder(idx, context, options);
      const message = {
        role: 'assistant',
        content: plan.content || [{ type: 'text', text: plan.text || 'ok' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: plan.stopReason || (plan.content?.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop'),
        timestamp: Date.now(),
      };
      stream.push({ type: 'start', partial: { ...message, content: [] } });
      for (let i = 0; i < message.content.length; i += 1) {
        const block = message.content[i];
        if (block.type === 'text') {
          stream.push({ type: 'text_start', contentIndex: i, partial: message });
          stream.push({ type: 'text_delta', contentIndex: i, delta: block.text, partial: message });
          stream.push({ type: 'text_end', contentIndex: i, content: block.text, partial: message });
        } else if (block.type === 'toolCall') {
          stream.push({ type: 'toolcall_start', contentIndex: i, partial: message });
          stream.push({ type: 'toolcall_end', contentIndex: i, toolCall: block, partial: message });
        }
      }
      stream.push({ type: 'done', reason: message.stopReason, message });
    })();
    return stream;
  };
  models.setProvider(createProvider({
    id: 'beeftv',
    name: 'BeeftvTest',
    baseUrl: 'http://127.0.0.1:1',
    auth: { apiKey: { resolve: async () => ({ auth: { apiKey: 'synthetic' }, source: 'test' }) } },
    models: [{
      id: 'scripted-model',
      name: 'Scripted',
      api: 'openai-completions',
      provider: 'beeftv',
      baseUrl: 'http://127.0.0.1:1',
      reasoning: false,
      input: ['text', 'image'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 4096,
    }],
    api: { stream: runStream, streamSimple: runStream },
  }));
  return { models, seenRequests };
}

describe('Studio digest afterTools deduplication & batch canvas ops', () => {
  test('10 write tool calls in one response trigger only 1 post-batch readCanvas while preserving external edit diff detection', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-digest-dedup-'));
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: Array.from({ length: 10 }, (_, i) => ({
            type: 'toolCall',
            id: `tc-w-${i + 1}`,
            name: 'canvas_nodes_create',
            arguments: { title: `节点${i + 1}` },
          })),
        };
      }
      return { text: '全部写入完成' };
    });

    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [{
        name: 'canvas_nodes_create',
        label: 'canvas.nodes.create',
        readOnly: false,
        replay: 'safe',
        description: '建节点',
        parameters: { type: 'object', properties: { title: { type: 'string' } } },
        execute: async (_id, args) => {
          canvasDoc.revision += 1;
          canvasDoc.nodes.push({ id: `n-${canvasDoc.revision}`, type: 'image', title: args.title, metadata: {} });
          return { content: [{ type: 'text', text: JSON.stringify({ revision: canvasDoc.revision }) }] };
        },
      }],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas' }),
      enableImageFitting: false,
    });

    try {
      const entry = await store.ensureSession('c1');
      const res1 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-batch-1',
        requestId: 'r-batch-1',
        content: '建 10 个节点',
        userText: '建 10 个节点',
        revisionBefore: 1,
      }));
      expect(res1.error).toBeNull();
      // Expected readCanvas calls for a 10-write tool round + final answer:
      // 1 (turn admission) + 0 (beforeRequest #1 reuses fresh admission snapshot) + 1 (afterTools once for all 10 writes) + 0 (beforeRequest #2 reuses fresh afterTools snapshot) = 2
      expect(readCount).toBe(2);

      // The 2nd model request within the same turn must NOT treat the agent's own 10 writes as external changes.
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).not.toContain('<canvas_changes>');
      expect(req2Text).not.toContain('自上次对话结束后：');

      // Simulate an external user edit on the canvas between turns.
      canvasDoc.revision += 1;
      canvasDoc.nodes.push({ id: 'user-added', type: 'image', title: '用户手加节点', metadata: {} });

      const res2 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-batch-2',
        requestId: 'r-batch-2',
        content: '继续下一步',
        userText: '继续下一步',
        revisionBefore: canvasDoc.revision,
      }));
      expect(res2.error).toBeNull();
      const req3Text = JSON.stringify(seenRequests[2]?.messages || []);
      expect(req3Text).toContain('<canvas_changes>');
      expect(req3Text).toContain('用户手加节点');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('terminating pending skill_script_run + plan_update round flushes afterTools digest once before ending', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-digest-propose-'));
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', id: 'tc-p', name: 'skill_script_run', arguments: { scriptPath: 'scripts/a.mjs' } },
            { type: 'toolCall', id: 'tc-u', name: 'plan_update', arguments: { goal: '出图', items: [{ id: 's1', title: '确认脚本', status: 'needs_user' }] } },
          ],
        };
      }
      return { text: '已确认，继续' };
    });

    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: (_c, _l, _g, turn) => [
        {
          name: 'skill_script_run',
          label: 'skill.script.run',
          readOnly: false,
          replay: 'unsafe',
          description: '运行技能脚本',
          parameters: { type: 'object', properties: { scriptPath: { type: 'string' } } },
          execute: async () => {
            canvasDoc.revision += 1;
            canvasDoc.nodes.push({ id: 'n-proposed', type: 'image', title: '脚本节点', metadata: {} });
            turn.scriptProposals = [...(turn.scriptProposals || []), { proposalId: 'sp-term', status: 'pending', scriptPath: 'scripts/a.mjs' }];
            return { content: [{ type: 'text', text: '{"status":"pending","proposal":{"proposalId":"sp-term","status":"pending"}}' }], details: { status: 'pending' } };
          },
        },
      ],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas' }),
      enableImageFitting: false,
    });

    try {
      const entry = await store.ensureSession('c1');
      const res1 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-term-1',
        requestId: 'r-term-1',
        content: '准备脚本并更新计划',
        userText: '准备脚本并更新计划',
        revisionBefore: 1,
      }));
      expect(res1.error).toBeNull();
      expect(res1.scriptProposals[0]?.proposalId).toBe('sp-term');
      expect(seenRequests.length).toBe(1);
      // 1 (turn admission) + 0 (beforeRequest #1 reuses fresh admission snapshot) + 1 (afterTools flush before terminate) = 2
      expect(readCount).toBe(2);

      // Next turn with NO external user edits must NOT falsely report the turn-1 write as external changes.
      const res2 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-term-2',
        requestId: 'r-term-2',
        content: '继续',
        userText: '继续',
        revisionBefore: canvasDoc.revision,
      }));
      expect(res2.error).toBeNull();
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).not.toContain('<canvas_changes>');
      expect(req2Text).not.toContain('自上次对话结束后：');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('canvasWriteView bounds 500-edge, 3000-move, and 3000-delete receipts', () => {
    const manyEdges = Array.from({ length: 500 }, (_, i) => ({
      fromNodeId: 'src-node-very-long-identifier-0001',
      toNodeId: `dst-node-very-long-identifier-${String(i).padStart(4, '0')}`,
      edgeId: `edge-${String(i).padStart(16, '0')}`,
      created: true,
      duplicate: false,
    }));
    const raw = {
      result: {
        canvasId: 'c1',
        revision: 8,
        createdCount: 500,
        duplicateCount: 0,
        createdEdgeIds: manyEdges.map((e) => e.edgeId),
        edges: manyEdges,
      },
    };
    const projected = canvasWriteView(raw, 'canvas.edges.create');
    expect(Buffer.byteLength(JSON.stringify(projected), 'utf8')).toBeLessThanOrEqual(40000);
    expect(projected.result.createdCount).toBe(500);
    expect(projected.result.omittedEdgeCount).toBeGreaterThan(0);
    expect(raw.result.edges.length).toBe(500); // original Go receipt not mutated

    const manyMoved = Array.from({ length: 3000 }, (_, i) => `moved-node-identifier-${String(i).padStart(6, '0')}`);
    const projectedMove = canvasWriteView({ result: { canvasId: 'c1', revision: 9, movedCount: 3000, movedNodeIds: manyMoved } }, 'canvas.nodes.move');
    expect(Buffer.byteLength(JSON.stringify(projectedMove), 'utf8')).toBeLessThanOrEqual(40000);
    expect(projectedMove.result.movedCount).toBe(3000);
    expect(projectedMove.result.omittedMovedNodeIdCount).toBeGreaterThan(0);

    const manyDeleted = Array.from({ length: 3000 }, (_, i) => `deleted-edge-identifier-${String(i).padStart(6, '0')}`);
    const projectedDel = canvasWriteView({ result: { canvasId: 'c1', revision: 10, deletedCount: 3000, deletedEdgeIds: manyDeleted } }, 'canvas.edges.delete');
    expect(Buffer.byteLength(JSON.stringify(projectedDel), 'utf8')).toBeLessThanOrEqual(40000);
    expect(projectedDel.result.deletedCount).toBe(3000);
    expect(projectedDel.result.omittedDeletedEdgeIdCount).toBeGreaterThan(0);
  });

  test('afterTools falls back to persisted turn.latestWriteRevision when in-memory dirty flag is lost (restart / codemode replay)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-digest-replay-'));
    const canvasDoc = {
      id: 'c1',
      title: 'Replay Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    let sessionEntry = null;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', id: 'tc-w1', name: 'canvas_nodes_create', arguments: { title: '重放写入节点' } },
            { type: 'toolCall', id: 'tc-r1', name: 'simulate_restart_flag_loss', arguments: {} },
          ],
        };
      }
      return { text: '恢复后继续完成' };
    });

    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: (_c, _l, _g, turn) => [
        {
          name: 'canvas_nodes_create',
          label: 'canvas.nodes.create',
          readOnly: false,
          replay: 'safe',
          description: '建节点',
          parameters: { type: 'object', properties: { title: { type: 'string' } } },
          execute: async (_id, args) => {
            canvasDoc.revision += 1;
            canvasDoc.nodes[0].title = args.title;
            collectTurnEffects(turn, 'canvas.node.update', { canvasId: 'c1', revision: canvasDoc.revision, nodeId: 'n0' }, 'op-replay-1');
            turn.latestCanvasRevision = { ...(turn.latestCanvasRevision || {}), c1: canvasDoc.revision };
            turn.latestWriteRevision = { ...(turn.latestWriteRevision || {}), c1: canvasDoc.revision };
            return { content: [{ type: 'text', text: JSON.stringify({ revision: canvasDoc.revision }) }] };
          },
        },
        {
          name: 'simulate_restart_flag_loss',
          label: 'canvas.get',
          readOnly: true,
          replay: 'safe',
          description: '模拟重启后内存脏标记丢失',
          parameters: { type: 'object', properties: {} },
          execute: async () => {
            if (sessionEntry) sessionEntry.studioDigestDirtyAfterTools = false;
            return { content: [{ type: 'text', text: '{"ok":true}' }] };
          },
        },
      ],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas' }),
      enableImageFitting: false,
    });

    try {
      sessionEntry = await store.ensureSession('c1');
      const res = await store.wait(sessionEntry, await store.submit(sessionEntry, {
        turnId: 't-replay-1',
        requestId: 'r-replay-1',
        content: '建一个节点',
        userText: '建一个节点',
        revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      // Even though studioDigestDirtyAfterTools was wiped mid-round, persisted turn.latestWriteRevision.c1 (2) > snapRev (1)
      // triggered the single afterTools refresh: 1 (admission) + 0 (beforeRequest#1) + 1 (afterTools) + 0 (beforeRequest#2) = 2.
      expect(readCount).toBe(2);
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).not.toContain('<canvas_changes>');
      expect(req2Text).not.toContain('自上次对话结束后：');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('mid-round revision_conflict preserves external <canvas_changes> instead of being swallowed by afterTools', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-digest-conflict-'));
    const canvasDoc = {
      id: 'c1',
      title: 'Conflict Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', id: 'tc-w1', name: 'canvas_nodes_create', arguments: { title: '助手写入1' } },
            { type: 'toolCall', id: 'tc-w2', name: 'canvas_conflict_write', arguments: {} },
          ],
        };
      }
      return { text: '已看到外部修改' };
    });

    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: (_c, _l, _g, turn) => [
        {
          name: 'canvas_nodes_create',
          label: 'canvas.nodes.create',
          readOnly: false,
          replay: 'safe',
          description: '建节点',
          parameters: { type: 'object', properties: { title: { type: 'string' } } },
          execute: async (_id, args) => {
            canvasDoc.revision += 1;
            canvasDoc.nodes[0].title = args.title;
            collectTurnEffects(turn, 'canvas.node.update', { canvasId: 'c1', revision: canvasDoc.revision, nodeId: 'n0' }, 'op-c1');
            turn.latestCanvasRevision = { ...(turn.latestCanvasRevision || {}), c1: canvasDoc.revision };
            turn.latestWriteRevision = { ...(turn.latestWriteRevision || {}), c1: canvasDoc.revision };
            return { content: [{ type: 'text', text: JSON.stringify({ revision: canvasDoc.revision }) }] };
          },
        },
        {
          name: 'canvas_conflict_write',
          label: 'canvas.node.update',
          readOnly: false,
          replay: 'safe',
          description: '模拟中途外部改画布触发冲突',
          parameters: { type: 'object', properties: {} },
          execute: async () => {
            // Simulate user editing canvas externally between tool 1 and tool 2.
            canvasDoc.revision += 1;
            canvasDoc.nodes.push({ id: 'user-mid-round', type: 'image', title: '用户中途插入节点', metadata: {} });
            // Mirrors operation-bridge.mjs setting turn.canvasContextChanged = true on revision_conflict.
            turn.canvasContextChanged = true;
            return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { reason: 'revision_conflict' } }) }] };
          },
        },
      ],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas' }),
      enableImageFitting: false,
    });

    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-conflict-1',
        requestId: 'r-conflict-1',
        content: '连续修改画布',
        userText: '连续修改画布',
        revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      // afterTools skipped computeDiff:false overwrite because canvasContextChanged=true:
      // 1 (admission) + 0 (beforeRequest#1 reuses fresh admission snapshot) + 0 (afterTools skipped) + 1 (beforeRequest#2 with diff) = 2.
      expect(readCount).toBe(2);
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      // Same-turn beforeRequest injects studioDiff into the transient <beeftv_studio> tail.
      expect(req2Text).toContain('自上次对话结束后：');
      expect(req2Text).toContain('用户中途插入节点');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('read-only canvas.get after external edit does not swallow <canvas_changes> diff in next request', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-digest-readonly-diff-'));
    const canvasDoc = {
      id: 'c1',
      title: 'ReadOnly Diff Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'tc-get', name: 'canvas_get', arguments: {} }],
        };
      }
      return { text: '已看到外部修改' };
    });

    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: (_c, _l, _g, turn) => [
        {
          name: 'canvas_get',
          label: 'canvas.get',
          readOnly: true,
          replay: 'safe',
          description: '只读读取画布',
          parameters: { type: 'object', properties: {} },
          execute: async () => {
            canvasDoc.revision = 2;
            canvasDoc.nodes.push({ id: 'ext-ro', type: 'image', title: '用户外部新增图', metadata: {} });
            // Read-only canvas.get updates latestCanvasRevision only, never latestWriteRevision.
            turn.latestCanvasRevision = { ...(turn.latestCanvasRevision || {}), c1: 2 };
            return { content: [{ type: 'text', text: JSON.stringify({ canvasId: 'c1', revision: 2 }) }] };
          },
        },
      ],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', revision: canvasDoc.revision, permissionMode: 'canvas' }),
      enableImageFitting: false,
    });

    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-ro-diff-1',
        requestId: 'r-ro-diff-1',
        content: '看看画布',
        userText: '看看画布',
        revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      expect(readCount).toBe(2);
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).toContain('自上次对话结束后：');
      expect(req2Text).toContain('用户外部新增图');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('authoritative auth revision skips redundant readCanvas when unchanged and refreshes with diff when bumped externally', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-digest-auth-rev-'));
    const canvasDoc = {
      id: 'c1',
      title: 'AuthRev Canvas',
      revision: 5,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'tc-r1', name: 'noop_read', arguments: {} }],
        };
      }
      if (idx === 1) {
        return {
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'tc-ext', name: 'external_edit', arguments: {} }],
        };
      }
      return { text: '完成' };
    });

    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [
        {
          name: 'noop_read',
          label: 'canvas.digest',
          readOnly: true,
          replay: 'safe',
          description: '只读检查',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }),
        },
        {
          name: 'external_edit',
          label: 'canvas.digest',
          readOnly: true,
          replay: 'safe',
          description: '模拟外部编辑导致 revision 递增',
          parameters: { type: 'object', properties: {} },
          execute: async () => {
            canvasDoc.revision = 6;
            canvasDoc.nodes.push({ id: 'ext-1', type: 'image', title: '外部新增图', metadata: {} });
            return { content: [{ type: 'text', text: '{"ok":true}' }] };
          },
        },
      ],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas', revision: canvasDoc.revision }),
      enableImageFitting: false,
    });

    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-auth-rev-1',
        requestId: 'r-auth-rev-1',
        content: '检查并继续',
        userText: '检查并继续',
        revisionBefore: 5,
      }));
      expect(res.error).toBeNull();
      // 1 (admission @ rev 5) + 0 (req #1 @ rev 5, fresh from admission) + 1 (req #2 after read-only tool, no studioContextVersion -> refreshes to pick up mandate/bible changes) + 1 (req #3 @ rev 6 after external bump) = 3
      expect(readCount).toBe(3);
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).not.toContain('外部新增图');
      const req3Text = JSON.stringify(seenRequests[2]?.messages || []);
      expect(req3Text).toContain('自上次对话结束后：');
      expect(req3Text).toContain('外部新增图');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('matching studioContextVersion skips readCanvas after read-only tool, and refreshes immediately when mandate/bible changes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-ctx-ver-'));
    const crypto = await import('node:crypto');
    const digestVer = (doc) => crypto.createHash('sha256').update(`${doc.creativeBibleDigest || ''}\0${doc.activeMandateDigest || ''}`).digest('hex');
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 5,
      activeMandateDigest: '测试预算包-ACTIVE-999',
      creativeBibleDigest: '赛博冰蓝',
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) return { stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc-ro', name: 'noop_read', arguments: {} }] };
      if (idx === 1) return { stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc-rev', name: 'revoke_mandate', arguments: {} }] };
      return { text: '完成' };
    });
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [
        {
          name: 'noop_read', label: 'canvas.digest', readOnly: true, replay: 'safe', description: '只读检查',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }),
        },
        {
          name: 'revoke_mandate', label: 'canvas.digest', readOnly: true, replay: 'safe', description: '外部撤销预算包（revision 不变）',
          parameters: { type: 'object', properties: {} },
          execute: async () => {
            canvasDoc.activeMandateDigest = '';
            return { content: [{ type: 'text', text: '{"ok":true}' }] };
          },
        },
      ],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas', revision: canvasDoc.revision, studioContextVersion: digestVer(canvasDoc) }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-ctx-ver-1', requestId: 'r-ctx-ver-1', content: '测试指纹', userText: '测试指纹', revisionBefore: 5,
      }));
      expect(res.error).toBeNull();
      // 1 (admission) + 0 (req #1) + 0 (req #2 matching rev+ctxVer) + 1 (req #3 mandate revoked, rev unchanged!) = 2
      expect(readCount).toBe(2);
      expect(JSON.stringify(seenRequests[1]?.messages || [])).toContain('测试预算包-ACTIVE-999');
      expect(JSON.stringify(seenRequests[2]?.messages || [])).not.toContain('测试预算包-ACTIVE-999');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('write tool reporting onCanvasObserved reuses that snapshot in afterTools with 0 extra readCanvas calls', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-observed-reuse-'));
    const crypto = await import('node:crypto');
    const digestVer = (doc) => crypto.createHash('sha256').update(`${doc.creativeBibleDigest || ''}\0${doc.activeMandateDigest || ''}`).digest('hex');
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 1,
      activeMandateDigest: '预算-ACTIVE',
      creativeBibleDigest: '赛博冰蓝',
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return { stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc-gen', name: 'fake_generate', arguments: {} }] };
      }
      return { text: '完成' };
    });
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [{
        name: 'fake_generate',
        label: 'canvas.generation.submit',
        readOnly: false,
        replay: 'safe',
        description: '模拟生成并唤醒时带回 canvas.get 结果',
        parameters: { type: 'object', properties: {} },
        execute: async (_id, _args, _signal, api) => {
          canvasDoc.revision = 2;
          canvasDoc.nodes.push({ id: 'n-bound', type: 'image', title: '已绑定主视觉图', metadata: { status: 'success', storageKey: 'resource:r1' } });
          api.onCanvasObserved?.({
            canvasId: 'c1',
            canvas: JSON.parse(JSON.stringify(canvasDoc)),
            activeMandateDigest: canvasDoc.activeMandateDigest,
            creativeBibleDigest: canvasDoc.creativeBibleDigest,
          });
          return { content: [{ type: 'text', text: JSON.stringify({ revision: 2, status: 'succeeded' }) }] };
        },
      }],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas', revision: canvasDoc.revision, studioContextVersion: digestVer(canvasDoc) }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-obs-1', requestId: 'r-obs-1', content: '生成主视觉', userText: '生成主视觉', revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      // 1 (admission) + 0 (afterTools reuses onCanvasObserved) + 0 (req #2 matches rev=2 & ctxVer) = 1
      expect(readCount).toBe(1);
      expect(JSON.stringify(seenRequests[1]?.messages || [])).toContain('已绑定主视觉图');
      expect(JSON.stringify(seenRequests[1]?.messages || [])).toContain('预算-ACTIVE');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('subsequent write tool clears _observedCanvasResult so afterTools refreshes from readCanvas', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-observed-clear-'));
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', id: 'tc-obs', name: 'write_with_obs', arguments: {} },
            { type: 'toolCall', id: 'tc-mut', name: 'write_after', arguments: {} },
          ],
        };
      }
      return { text: '完成' };
    });
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [
        {
          name: 'write_with_obs',
          label: 'canvas.generation.submit',
          readOnly: false,
          replay: 'safe',
          description: '先写并上报观察',
          parameters: { type: 'object', properties: {} },
          execute: async (_id, _args, _signal, api) => {
            canvasDoc.revision = 2;
            canvasDoc.nodes.push({ id: 'n-obs', type: 'image', title: '观察图', metadata: {} });
            api.onCanvasObserved?.({ canvasId: 'c1', canvas: JSON.parse(JSON.stringify(canvasDoc)) });
            return { content: [{ type: 'text', text: '{"revision":2}' }] };
          },
        },
        {
          name: 'write_after',
          label: 'canvas.nodes.create',
          readOnly: false,
          replay: 'safe',
          description: '后写未上报观察',
          parameters: { type: 'object', properties: {} },
          execute: async () => {
            canvasDoc.revision = 3;
            canvasDoc.nodes.push({ id: 'n-after', type: 'image', title: '后续写入图', metadata: {} });
            return { content: [{ type: 'text', text: '{"revision":3}' }] };
          },
        },
      ],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas', revision: canvasDoc.revision }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-obs-clear', requestId: 'r-obs-clear', content: '连写两步', userText: '连写两步', revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      // 1 (admission) + 1 (afterTools must call readCanvas because write_after cleared observation) = 2
      expect(readCount).toBe(2);
      expect(JSON.stringify(seenRequests[1]?.messages || [])).toContain('后续写入图');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('invalid or mismatched canvasId in onCanvasObserved safely falls back to readCanvas', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-observed-invalid-'));
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return { stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc-bad', name: 'bad_obs', arguments: {} }] };
      }
      return { text: '完成' };
    });
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [{
        name: 'bad_obs',
        label: 'canvas.generation.submit',
        readOnly: false,
        replay: 'safe',
        description: '上报跨画布观察',
        parameters: { type: 'object', properties: {} },
        execute: async (_id, _args, _signal, api) => {
          canvasDoc.revision = 2;
          canvasDoc.nodes.push({ id: 'n-real', type: 'image', title: '真实画布图', metadata: {} });
          api.onCanvasObserved?.({
            canvasId: 'other-canvas',
            canvas: { revision: 99, nodes: [{ id: 'wrong', type: 'image', title: '错误画布节点', metadata: {} }], connections: [] },
          });
          return { content: [{ type: 'text', text: '{"revision":2}' }] };
        },
      }],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas', revision: canvasDoc.revision }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-obs-bad', requestId: 'r-obs-bad', content: '跨画布保护', userText: '跨画布保护', revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      expect(readCount).toBe(2);
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).toContain('真实画布图');
      expect(req2Text).not.toContain('错误画布节点');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('same-canvasId malformed or stale-revision onCanvasObserved falls back to readCanvas', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-observed-stale-'));
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 3,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return { stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc-stale', name: 'stale_or_bad_obs', arguments: {} }] };
      }
      return { text: '完成' };
    });
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [{
        name: 'stale_or_bad_obs',
        label: 'canvas.generation.submit',
        readOnly: false,
        replay: 'safe',
        description: '先上报高版本再上报旧版本与畸形载荷',
        parameters: { type: 'object', properties: {} },
        execute: async (_id, _args, _signal, api) => {
          canvasDoc.revision = 4;
          canvasDoc.nodes.push({ id: 'n-fresh', type: 'image', title: '最新画布图', metadata: {} });
          // Older revision than admission (3) and malformed nodes should never replace fresh canvas.
          api.onCanvasObserved?.({ canvasId: 'c1', canvas: { revision: 2, nodes: [{ id: 'old', type: 'image', title: '过期图', metadata: {} }], connections: [] } });
          api.onCanvasObserved?.({ canvasId: 'c1', canvas: { revision: 10, nodes: 'not-an-array', connections: [] } });
          return { content: [{ type: 'text', text: '{"revision":4}' }] };
        },
      }],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas', revision: canvasDoc.revision }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-obs-stale', requestId: 'r-obs-stale', content: '过期保护', userText: '过期保护', revisionBefore: 3,
      }));
      expect(res.error).toBeNull();
      expect(readCount).toBe(2);
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).toContain('最新画布图');
      expect(req2Text).not.toContain('过期图');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('turn 2 admission skips readCanvas when revision, studioContextVersion, and selection are unchanged', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-admit-skip-'));
    const crypto = await import('node:crypto');
    const digestVer = (doc) => crypto.createHash('sha256').update(`${doc.creativeBibleDigest || ''}\0${doc.activeMandateDigest || ''}`).digest('hex');
    const canvasDoc = {
      id: 'c1',
      title: 'Test Canvas',
      revision: 5,
      activeMandateDigest: '预算-A',
      creativeBibleDigest: '圣经-A',
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models } = makeScriptedModels(() => ({ text: 'ok' }));
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: () => [],
      authorizeTurn: async () => ({
        open: true,
        canvasId: 'c1',
        permissionMode: 'canvas',
        revision: canvasDoc.revision,
        studioContextVersion: digestVer(canvasDoc),
      }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const r1 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-admit-1', requestId: 'r-admit-1', content: '第一轮', userText: '第一轮', revisionBefore: 5, selectedNodeIds: ['n0'],
      }));
      expect(r1.error).toBeNull();
      expect(readCount).toBe(1);

      const r2 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-admit-2', requestId: 'r-admit-2', content: '第二轮', userText: '第二轮', revisionBefore: 5, selectedNodeIds: ['n0'],
      }));
      expect(r2.error).toBeNull();
      // Turn 2 admission reuses turn 1 digest with 0 extra readCanvas calls.
      expect(readCount).toBe(1);

      // Selection change forces refresh on turn 3.
      const r3 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-admit-3', requestId: 'r-admit-3', content: '第三轮', userText: '第三轮', revisionBefore: 5, selectedNodeIds: [],
      }));
      expect(r3.error).toBeNull();
      expect(readCount).toBe(2);

      // Mandate change without revision bump invalidates admission cache on turn 4.
      canvasDoc.activeMandateDigest = '预算-B';
      const r4 = await store.wait(entry, await store.submit(entry, {
        turnId: 't-admit-4', requestId: 'r-admit-4', content: '第四轮', userText: '第四轮', revisionBefore: 5, selectedNodeIds: [],
      }));
      expect(r4.error).toBeNull();
      expect(readCount).toBe(3);
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('read-only canvas.get reporting onCanvasObserved is reused by beforeRequest while preserving external diff', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-ro-obs-reuse-'));
    const canvasDoc = {
      id: 'c1',
      title: 'ReadOnly Reuse Canvas',
      revision: 1,
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'tc-get-obs', name: 'canvas_get', arguments: {} }],
        };
      }
      return { text: '已复用观察结果' };
    });
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: (_c, _l, _g, turn) => [{
        name: 'canvas_get',
        label: 'canvas.get',
        readOnly: true,
        replay: 'safe',
        description: '只读读取画布并上报观察快照',
        parameters: { type: 'object', properties: {} },
        execute: async (_id, _args, _signal, api) => {
          canvasDoc.revision = 2;
          canvasDoc.nodes.push({ id: 'ext-obs', type: 'image', title: '外部新节点观察', metadata: {} });
          turn.latestCanvasRevision = { ...(turn.latestCanvasRevision || {}), c1: 2 };
          api.onCanvasObserved?.({ canvasId: 'c1', canvas: JSON.parse(JSON.stringify(canvasDoc)) });
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: 'c1', revision: 2 }) }] };
        },
      }],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', revision: canvasDoc.revision, permissionMode: 'canvas' }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-ro-obs-1', requestId: 'r-ro-obs-1', content: '看看画布', userText: '看看画布', revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      // 1 (admission) + 0 (afterTools preserves observed; beforeRequest reuses it with computeDiff:true) = 1
      expect(readCount).toBe(1);
      const req2Text = JSON.stringify(seenRequests[1]?.messages || []);
      expect(req2Text).toContain('自上次对话结束后：');
      expect(req2Text).toContain('外部新节点观察');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test('beforeRequest rejects stale onCanvasObserved when mandate changes without bumping canvas revision', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-ro-obs-mandate-'));
    const crypto = await import('node:crypto');
    const digestVer = (doc) => crypto.createHash('sha256').update(`${doc.creativeBibleDigest || ''}\0${doc.activeMandateDigest || ''}`).digest('hex');
    const canvasDoc = {
      id: 'c1',
      title: 'Mandate Guard Canvas',
      revision: 1,
      activeMandateDigest: '旧预算-ACTIVE-111',
      creativeBibleDigest: '圣经-1',
      nodes: [{ id: 'n0', type: 'image', title: '初始图', metadata: {} }],
      connections: [],
    };
    let readCount = 0;
    const { models, seenRequests } = makeScriptedModels((idx) => {
      if (idx === 0) {
        return {
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'tc-get-stale-mandate', name: 'canvas_get', arguments: {} }],
        };
      }
      return { text: '已刷新并丢弃旧预算' };
    });
    const store = createDurableSessionStore({
      sessionRoot: path.join(dir, 'sessions'),
      workspaceRoot: path.join(dir, 'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId: 'scripted-model' }),
      readCanvas: async () => {
        readCount += 1;
        return JSON.parse(JSON.stringify(canvasDoc));
      },
      buildTools: (_c, _l, _g, turn) => [{
        name: 'canvas_get',
        label: 'canvas.get',
        readOnly: true,
        replay: 'safe',
        description: '读取画布后模拟外部撤销预算（revision 不变）',
        parameters: { type: 'object', properties: {} },
        execute: async (_id, _args, _signal, api) => {
          const observedSnapshot = JSON.parse(JSON.stringify(canvasDoc));
          api.onCanvasObserved?.({
            canvasId: 'c1',
            canvas: observedSnapshot,
            activeMandateDigest: observedSnapshot.activeMandateDigest,
            creativeBibleDigest: observedSnapshot.creativeBibleDigest,
          });
          // Revoke mandate AFTER observation without bumping revision.
          canvasDoc.activeMandateDigest = '';
          turn.latestCanvasRevision = { ...(turn.latestCanvasRevision || {}), c1: canvasDoc.revision };
          return { content: [{ type: 'text', text: JSON.stringify({ canvasId: 'c1', revision: canvasDoc.revision }) }] };
        },
      }],
      authorizeTurn: async () => ({
        open: true,
        canvasId: 'c1',
        revision: canvasDoc.revision,
        studioContextVersion: digestVer(canvasDoc),
        permissionMode: 'canvas',
      }),
      enableImageFitting: false,
    });
    try {
      const entry = await store.ensureSession('c1');
      const res = await store.wait(entry, await store.submit(entry, {
        turnId: 't-ro-obs-mandate', requestId: 'r-ro-obs-mandate', content: '看看画布', userText: '看看画布', revisionBefore: 1,
      }));
      expect(res.error).toBeNull();
      expect(readCount).toBe(2);
      expect(JSON.stringify(seenRequests[0]?.messages || [])).toContain('旧预算-ACTIVE-111');
      expect(JSON.stringify(seenRequests[1]?.messages || [])).not.toContain('旧预算-ACTIVE-111');
    } finally {
      await store.disposeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
