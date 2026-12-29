import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createOperationBridge } from './operation-bridge.mjs';
import { newTurnAccumulator, resetTurnAccumulator } from './canvas-turn.mjs';
import * as studio from './studio-digest.mjs';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai/utils/transcript';

test('request overlay strips transient studio/plan from system sections, orders instructions first, and appends transient context at tail', () => {
  assert.equal(typeof studio.withCurrentStudio, 'function');
  const history = [
    {
      role: 'system',
      content: 'instructions',
      toolsAdded: [{ name: 'canvas_get' }],
      sections: {
        beeftv_skill_catalog: '<beeftv_skill_catalog>\ncatalog\n</beeftv_skill_catalog>',
        instructions: '<instructions>\nrules\n</instructions>',
        beeftv_plan: 'keep plan',
        beeftv_studio: 'revision 22',
      },
    },
    { role: 'user', content: 'continue', timestamp: 1 },
  ];
  const messages = studio.withCurrentStudio(history, 'revision 23', { planText: 'keep plan' });
  const system = getCurrentSystemMessage(messages);
  assert.deepEqual(Object.keys(system.sections), ['instructions', 'beeftv_skill_catalog']);
  assert.equal(system.sections.beeftv_studio, undefined);
  assert.equal(system.sections.beeftv_plan, undefined);
  assert.equal(system.toolsAdded[0].name, 'canvas_get');
  assert.equal(history[0].sections.beeftv_studio, 'revision 22');
  assert.equal(messages[1], history[1]);
  assert.equal(messages.at(-1).role, 'user');
  assert.match(messages.at(-1).content[0].text, /<beeftv_plan>\nkeep plan\n<\/beeftv_plan>/);
  assert.match(messages.at(-1).content[0].text, /<beeftv_studio>\nrevision 23\n<\/beeftv_studio>/);
  assert.doesNotMatch(JSON.stringify(messages), /revision 22/);
  const failedReadMessages = studio.withCurrentStudio(messages, '');
  assert.equal(failedReadMessages.length, messages.length);
  assert.match(failedReadMessages.at(-1).content[0].text, /无法读取/);
});

async function bridgeFixture(run, { readFailure = false, unknownOutcome = false, createResponse = null } = {}) {
  const original = globalThis.fetch;
  const requests = [];
  const generation = { permissionMode: 'canvas', modelEpoch: 0, intentEpoch: 0 };
  const turn = newTurnAccumulator(); turn.turnId = 'conflict-test';
  globalThis.fetch = async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    requests.push({ url, body });
    if (url.endsWith('/ops')) return Response.json({ code: 0, data: { ops: [{
      id: 'canvas.nodes.create', summary: 'create', assistantModes: ['canvas'], readOnly: false,
      params: { type: 'object', properties: { canvasId: { type: 'string' }, expectedRevision: { type: 'integer' }, nodes: { type: 'array' } } },
    }] } });
    if (url.endsWith('/canvas.get') && readFailure) throw new Error('read connection failed');
    if (url.endsWith('/canvas.get')) return Response.json({ code: 0, data: { result: {
      canvasId: 'canvas', canvas: { revision: 23, nodes: [{ id: 'kept', type: 'text', title: 'User edit' }], connections: [] },
    } } });
    if (unknownOutcome) throw new Error('connection closed after dispatch');
    if (typeof createResponse === 'function') return createResponse(body);
    return Response.json({ code: 409, reason: 'stale_revision', msg: 'changed' }, { status: 409 });
  };
  try {
    const bridge = createOperationBridge({ opsUrl: 'http://fixture', hostToken: 'synthetic', turnBudgetContext: new AsyncLocalStorage() });
    await bridge.loadDescriptors();
    const tool = bridge.buildTools('canvas', [], generation, turn, 'session')[0];
    await run({ tool, bridge, turn, generation, requests });
  } finally { globalThis.fetch = original; }
}

test('a rejected canvas write returns current evidence and fences queued writes without replaying the operation', async () => {
  await bridgeFixture(async ({ tool, bridge, turn, generation, requests }) => {
    await assert.rejects(tool.execute('first', { expectedRevision: 22, nodes: [] }), error => {
      assert.match(error.message, /stale_revision/);
      assert.match(error.message, /changed/);
      assert.match(error.message, /23/);
      assert.match(error.message, /User edit/);
      return true;
    });
    await assert.rejects(tool.execute('queued', { expectedRevision: 23, nodes: [] }), /canvas_context_changed/);
    const restored = JSON.parse(JSON.stringify(turn));
    const resumed = bridge.buildTools('canvas', [], generation, restored, 'session')[0];
    await assert.rejects(resumed.execute('after-restart', { expectedRevision: 23, nodes: [] }), /canvas_context_changed/);
    assert.equal(requests.filter(r => r.url.endsWith('/canvas.nodes.create')).length, 1);
    assert.deepEqual(turn.latestCanvasRevision, {});
    resetTurnAccumulator(turn, 23, 'new-turn');
    assert.equal(turn.canvasContextChanged, undefined);
    turn.studioReadAvailable = false;
    await assert.rejects(tool.execute('unavailable', { expectedRevision: 23, nodes: [] }), /canvas_snapshot_unavailable/);
    assert.equal(requests.filter(r => r.url.endsWith('/canvas.nodes.create')).length, 1);
  });
});

test('duplicate_node_title 409 preserves exact server message and does not fence subsequent writes', async () => {
  await bridgeFixture(async ({ tool, turn, requests }) => {
    await assert.rejects(
      tool.execute('dup-1', { expectedRevision: 22, nodes: [{ title: '镜头 B · 视频', type: 'video' }] }),
      (error) => {
        assert.equal(error.reason, 'duplicate_node_title');
        assert.match(error.message, /duplicate_node_title: 标题已存在: 镜头 B · 视频/);
        assert.doesNotMatch(error.message, /stale_revision|画布已变化/);
        return true;
      },
    );
    assert.equal(turn.canvasContextChanged, undefined);
    assert.equal(requests.filter(r => r.url.endsWith('/canvas.get')).length, 0);

    const renamed = await tool.execute('fresh-2', { expectedRevision: 22, nodes: [{ title: '镜头 B2 · 视频', type: 'video' }] });
    assert.equal(requests.filter(r => r.url.endsWith('/canvas.nodes.create')).length, 2);
    assert.match(JSON.stringify(renamed), /node-b2/);
    assert.equal(turn.latestCanvasRevision['canvas'], 23);
  }, {
    createResponse: (body) => {
      const title = body?.params?.nodes?.[0]?.title;
      if (title === '镜头 B · 视频') {
        return Response.json({ code: 409, reason: 'duplicate_node_title', msg: '标题已存在: 镜头 B · 视频' }, { status: 409 });
      }
      return Response.json({
        code: 0,
        data: {
          result: {
            canvasId: 'canvas',
            revision: 23,
            created: [{ id: 'node-b2', title, type: 'video' }],
          },
        },
      });
    },
  });
});

test('failed conflict recovery leaves the scene unknown and persists the write fence', async () => {
  await bridgeFixture(async ({ tool, turn, requests }) => {
    await assert.rejects(tool.execute('conflict', { expectedRevision: 22, nodes: [] }), /最新画布读取失败/);
    assert.equal(turn.studioReadAvailable, false);
    assert.equal(turn.canvasContextChanged, true);
    await assert.rejects(tool.execute('queued', { expectedRevision: 23, nodes: [] }), /canvas_snapshot_unavailable/);
    assert.equal(requests.filter(r => r.url.endsWith('/canvas.nodes.create')).length, 1);
  }, { readFailure: true });
});

test('unknown network outcomes neither rebase nor retry a potentially committed operation', async () => {
  await bridgeFixture(async ({ tool, turn, requests }) => {
    await assert.rejects(tool.execute('unknown', { expectedRevision: 22, nodes: [] }), /connection closed/);
    assert.equal(requests.filter(r => r.url.endsWith('/canvas.nodes.create')).length, 1);
    assert.equal(requests.filter(r => r.url.endsWith('/canvas.get')).length, 0);
    assert.equal(turn.canvasContextChanged, undefined);
    assert.equal(turn.writeRequests[0].sentRevision, 22);
    assert.deepEqual(turn.latestCanvasRevision, {});
  }, { unknownOutcome: true });
});

test('explicit canvas.get after stale_revision clears canvasContextChanged and permits fresh write', async () => {
  const original = globalThis.fetch;
  let createCalls = 0;
  const generation = { permissionMode: 'canvas', modelEpoch: 0, intentEpoch: 0 };
  const turn = newTurnAccumulator(); turn.turnId = 'reread-unlock-test';
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/ops')) {
      return Response.json({ code: 0, data: { ops: [
        { id: 'canvas.get', summary: 'get', assistantModes: ['canvas'], readOnly: true, params: { type: 'object', properties: { canvasId: { type: 'string' } } } },
        { id: 'canvas.nodes.create', summary: 'create', assistantModes: ['canvas'], readOnly: false, params: { type: 'object', properties: { canvasId: { type: 'string' }, expectedRevision: { type: 'integer' }, nodes: { type: 'array' } } } },
      ] } });
    }
    if (url.endsWith('/canvas.get')) {
      return Response.json({ code: 0, data: { result: { canvasId: 'canvas', canvas: { revision: 23, nodes: [], connections: [] } } } });
    }
    createCalls += 1;
    if (createCalls === 1) {
      return Response.json({ code: 409, reason: 'stale_revision', msg: 'changed' }, { status: 409 });
    }
    const body = JSON.parse(options.body);
    assert.equal(body.params.expectedRevision, 23);
    return Response.json({ code: 0, data: { result: { canvasId: 'canvas', revision: 24, created: [{ id: 'n-ok', type: 'image' }] } } });
  };
  try {
    const bridge = createOperationBridge({ opsUrl: 'http://fixture', hostToken: 'synthetic', turnBudgetContext: new AsyncLocalStorage() });
    await bridge.loadDescriptors();
    const tools = bridge.buildTools('canvas', [], generation, turn, 'session');
    const getTool = tools.find(t => t.label === 'canvas.get');
    const createTool = tools.find(t => t.label === 'canvas.nodes.create');
    await assert.rejects(createTool.execute('first', { expectedRevision: 22, nodes: [] }), /stale_revision/);
    assert.equal(turn.canvasContextChanged, true);
    await getTool.execute('reread', {});
    assert.equal(turn.canvasContextChanged, undefined);
    assert.equal(turn.studioReadAvailable, true);
    const created = await createTool.execute('second', { expectedRevision: 23, nodes: [{ type: 'image' }] });
    assert.match(JSON.stringify(created), /n-ok/);
    assert.equal(createCalls, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('rebasable writes make expectedRevision optional and auto-fill from latestCanvasRevision, writeChains, or live canvas.get while canvas.document.commit keeps it required', async () => {
  const original = globalThis.fetch;
  const seen = [];
  let rev = 10;
  let getCalls = 0;
  const generation = { permissionMode: 'canvas', modelEpoch: 0, intentEpoch: 0 };
  const turn = newTurnAccumulator(); turn.turnId = 'auto-rev-test';
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/ops')) {
      return Response.json({ code: 0, data: { ops: [
        { id: 'canvas.nodes.create', summary: 'create', assistantModes: ['canvas'], readOnly: false, params: { type: 'object', properties: { canvasId: { type: 'string' }, expectedRevision: { type: 'integer' }, nodes: { type: 'array' } }, required: ['canvasId', 'expectedRevision', 'nodes'] } },
        { id: 'canvas.node.update', summary: 'update', assistantModes: ['canvas'], readOnly: false, params: { type: 'object', properties: { canvasId: { type: 'string' }, nodeId: { type: 'string' }, expectedRevision: { type: 'integer' }, patch: { type: 'object' } }, required: ['canvasId', 'nodeId', 'expectedRevision', 'patch'] } },
        { id: 'canvas.document.commit', summary: 'commit', assistantModes: ['canvas'], readOnly: false, params: { type: 'object', properties: { canvasId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['canvasId', 'expectedRevision'] } },
      ] } });
    }
    if (url.endsWith('/canvas.get')) {
      getCalls += 1;
      return Response.json({ code: 0, data: { result: { canvasId: 'canvas', canvas: { revision: rev, nodes: [], connections: [] } } } });
    }
    const body = JSON.parse(options.body);
    seen.push({ url, expectedRevision: body.params.expectedRevision });
    if (body.params.expectedRevision !== rev) {
      return Response.json({ code: 409, reason: 'stale_revision', msg: 'changed' }, { status: 409 });
    }
    rev += 1;
    return Response.json({ code: 0, data: { result: { canvasId: 'canvas', revision: rev, created: [{ id: 'n1', type: 'image' }] } } });
  };
  try {
    const bridge = createOperationBridge({ opsUrl: 'http://fixture', hostToken: 'synthetic', turnBudgetContext: new AsyncLocalStorage() });
    await bridge.loadDescriptors();
    const tools = bridge.buildTools('canvas', [], generation, turn, 'session');
    const createTool = tools.find(t => t.label === 'canvas.nodes.create');
    const updateTool = tools.find(t => t.label === 'canvas.node.update');
    const commitTool = tools.find(t => t.label === 'canvas.document.commit');
    assert.equal(createTool.parameters.required.includes('expectedRevision'), false);
    assert.equal(updateTool.parameters.required.includes('expectedRevision'), false);
    assert.equal(commitTool.parameters.required.includes('expectedRevision'), true);
    assert.equal(createTool.parameters.properties.expectedRevision.type, 'integer');

    // First write with omitted expectedRevision falls back to live canvas.get (10 -> 11).
    await createTool.execute('c1', { nodes: [{ type: 'image' }] });
    assert.equal(getCalls, 1);
    assert.equal(seen[0].expectedRevision, 10);
    // Second chained write reuses writeChains/latestCanvasRevision (11 -> 12) without another canvas.get.
    await updateTool.execute('u1', { nodeId: 'n1', patch: { title: '新版' } });
    assert.equal(getCalls, 1);
    assert.equal(seen[1].expectedRevision, 11);
    // External edit bumps canvas to 13, canvas.get updates latestCanvasRevision to 13 while writeChains stays at 12.
    rev = 13;
    const getRes = await createTool.execute('u2-check', { expectedRevision: 13, nodes: [{ type: 'image' }] }).catch(() => null);
    assert.ok(getRes);
    // Actually simulate a pure read updating latestCanvasRevision beyond writeChains head.
    rev = 15;
    turn.latestCanvasRevision = { canvas: 15 };
    await updateTool.execute('u3', { nodeId: 'n1', patch: { title: '外部修改后再改' } });
    assert.equal(seen.at(-1).expectedRevision, 15);
    // Explicit stale expectedRevision still triggers strict 409 and sets canvasContextChanged.
    await assert.rejects(createTool.execute('stale', { expectedRevision: 9, nodes: [] }), /stale_revision/);
    assert.equal(turn.canvasContextChanged, true);
  } finally {
    globalThis.fetch = original;
  }
});

test('auto-fill fails closed when canvas.get cannot resolve revision and skips estimateOnly upscale calls', async () => {
  const original = globalThis.fetch;
  let getCalls = 0;
  let upscaleCalls = 0;
  let createCalls = 0;
  const generation = { permissionMode: 'canvas', modelEpoch: 0, intentEpoch: 0 };
  const turn = newTurnAccumulator(); turn.turnId = 'auto-rev-failclosed';
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/ops')) {
      return Response.json({ code: 0, data: { ops: [
        { id: 'canvas.nodes.create', summary: 'create', assistantModes: ['canvas'], readOnly: false, params: { type: 'object', properties: { canvasId: { type: 'string' }, expectedRevision: { type: 'integer' }, nodes: { type: 'array' } }, required: ['canvasId', 'expectedRevision', 'nodes'] } },
        { id: 'canvas.media.upscale', summary: 'upscale', assistantModes: ['canvas'], readOnly: false, params: { type: 'object', properties: { canvasId: { type: 'string' }, nodeId: { type: 'string' }, expectedRevision: { type: 'integer' }, estimateOnly: { type: 'boolean' } }, required: ['canvasId', 'nodeId'] } },
      ] } });
    }
    if (url.endsWith('/canvas.get')) {
      getCalls += 1;
      throw new Error('backend unavailable');
    }
    if (url.endsWith('/canvas.media.upscale')) {
      upscaleCalls += 1;
      const body = JSON.parse(options.body);
      assert.equal(body.params.expectedRevision, undefined);
      return Response.json({ code: 0, data: { result: { estimate: { amountCny: 0.1 } } } });
    }
    createCalls += 1;
    return Response.json({ code: 0, data: { result: {} } });
  };
  try {
    const bridge = createOperationBridge({ opsUrl: 'http://fixture', hostToken: 'synthetic', turnBudgetContext: new AsyncLocalStorage() });
    await bridge.loadDescriptors();
    const tools = bridge.buildTools('canvas', [], generation, turn, 'session');
    const upscaleTool = tools.find(t => t.label === 'canvas.media.upscale');
    const createTool = tools.find(t => t.label === 'canvas.nodes.create');
    // estimateOnly skips auto-fill & chainWrite entirely (0 canvas.get calls).
    await upscaleTool.execute('est-1', { nodeId: 'n1', estimateOnly: true });
    assert.equal(getCalls, 0);
    assert.equal(upscaleCalls, 1);
    assert.equal(turn.writeRequests?.length || 0, 0);
    // Non-estimate write fails closed when canvas.get fails.
    await assert.rejects(createTool.execute('fail-1', { nodes: [{ type: 'image' }] }), /canvas_snapshot_unavailable/);
    assert.equal(getCalls, 1);
    assert.equal(createCalls, 0);
  } finally {
    globalThis.fetch = original;
  }
});
