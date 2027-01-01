import { describe, expect, test } from 'bun:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import {
  Harness,
  MemoryStorage,
  ROOT_CONVERSATION_ID,
  createRegistry,
  defineExtension,
  defineTool,
} from '@earendil-works/pi-durable';
import {
  EDITOR_SUBAGENT_TOOL_NAMES,
  buildEditorInstructions,
  createEditorReviewHostTool,
  isRootConversation,
} from './editor-subagent.mjs';

function makeStream(msg) {
  const s = createAssistantMessageEventStream();
  queueMicrotask(() => {
    s.push({ type: 'start', partial: msg });
    s.push({ type: 'done', reason: msg.stopReason, message: msg });
    s.end(msg);
  });
  return s;
}

describe('Pi 1.12 native independent editor subagent', () => {
  test('spawns isolated child conversation with read-only media tools only and returns cut sheet', async () => {
    const CTX = BACKGROUND_CONTEXT;
    const storage = new MemoryStorage();
    const registry = createRegistry();

    const inspectedCalls = [];
    const seenToolNamesPerRequest = [];
    let paidGenCalled = false;

    const mediaOverviewTool = defineTool({
      name: 'media_overview',
      description: 'Inspect media clip frames & audio',
      parameters: { type: 'object', properties: { nodeId: { type: 'string' } }, required: ['nodeId'] },
      replay: 'safe',
      execute: async (args) => {
        inspectedCalls.push(args.nodeId);
        return { output: [{ type: 'text', text: `Inspected ${args.nodeId}: repetitive punches at 9.2s-12s, clean rain at 0.5s-4.5s.` }] };
      },
    });
    const paidSubmitTool = defineTool({
      name: 'canvas_generation_submit',
      description: 'Paid generation submit (must NEVER be exposed to editor subagent)',
      parameters: { type: 'object', properties: { nodeId: { type: 'string' } }, required: ['nodeId'] },
      replay: 'unsafe',
      execute: async () => {
        paidGenCalled = true;
        return { output: [{ type: 'text', text: 'SHOULD NOT RUN' }] };
      },
    });

    const entry = {
      canvasId: 'canvas-1936',
      sessionLocale: 'zh-CN',
      turn: { locale: 'zh-CN' },
      log: [],
      harness: null,
      root: null,
    };

    const readOnlyExt = defineExtension({
      name: 'test.media.readonly',
      tools: [mediaOverviewTool],
    });
    const paidExt = defineExtension({
      name: 'test.paid.write',
      tools: [paidSubmitTool],
    });

    const editorHostToolSpec = createEditorReviewHostTool({
      entry,
      getEditorTools: () => [mediaOverviewTool, paidSubmitTool].filter((t) => EDITOR_SUBAGENT_TOOL_NAMES.has(t.name)),
      getEditorExtensions: () => [readOnlyExt],
    });
    const editorTool = defineTool({
      name: editorHostToolSpec.name,
      description: editorHostToolSpec.description,
      parameters: editorHostToolSpec.parameters,
      replay: 'safe',
      execute: async (args, api, context) => {
        const res = await editorHostToolSpec.execute(String(api.taskId), args, context.abortSignal, {
          durableApi: api,
          durableContext: context,
        });
        return { output: res.content, details: res.details };
      },
    });
    const hostExt = defineExtension({
      name: 'test.host.editor',
      tools: [editorTool],
    });

    registry.install(readOnlyExt);
    registry.install(paidExt);
    registry.install(hostExt);

    const model = {
      id: 'mock-director-model',
      name: 'Mock Director',
      api: 'openai-completions',
      provider: 'mock',
      baseUrl: 'http://127.0.0.1:1',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 4096,
    };
    let reqCount = 0;
    const streamFn = (_model, req) => {
        reqCount += 1;
        const sysMsgs = (req.messages || []).filter((m) => m?.role === 'system');
        const sysText = sysMsgs.map((m) => JSON.stringify(m.sections || m.content || '')).join('\n');
        const toolNames = sysMsgs.flatMap((m) => (m.toolsAdded || []).map((t) => t.name));
        seenToolNamesPerRequest.push(toolNames);
        const isEditor = sysText.includes('独立电影剪辑师');
        if (!isEditor && reqCount === 1) {
          return makeStream({
            role: 'assistant',
            content: [{
              type: 'toolCall',
              id: 'call-editor-1',
              name: 'studio_editor_review',
              arguments: { goal: '民国雨夜咏春功夫片', nodeIds: ['act1-node', 'act2-node'] },
            }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'toolUse',
            timestamp: Date.now(),
          });
        }
        if (isEditor && inspectedCalls.length === 0) {
          return makeStream({
            role: 'assistant',
            content: [{
              type: 'toolCall',
              id: 'call-inspect-1',
              name: 'media_overview',
              arguments: { nodeId: 'act1-node' },
            }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'toolUse',
            timestamp: Date.now(),
          });
        }
        if (isEditor) {
          return makeStream({
            role: 'assistant',
            content: [{
              type: 'text',
              text: '精剪指导单：1) 裁掉 act1-node 9.2s-12s 重复出拳；2) 接缝加 audioCrossfadeMs: 120；3) 抽 0.5s-4.5s 纯雨声 loop:true 铺底。',
            }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'stop',
            timestamp: Date.now(),
          });
        }
        return makeStream({
          role: 'assistant',
          content: [{ type: 'text', text: '已收到独立剪辑师精剪指导单，准备执行时间线精剪交付。' }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: 'stop',
          timestamp: Date.now(),
        });
    };
    const models = {
      getModel: () => model,
      getAuth: async () => ({ apiKey: 'test-key' }),
      refresh: async () => {},
      checkAuth: async () => ({ ok: true }),
      getAvailable: () => [model],
      getAvailableOfType: () => [model],
      getAllAvailable: () => [model],
      getAll: () => [model],
      stream: streamFn,
      streamSimple: streamFn,
      complete: async (...a) => (await streamFn(...a).result()),
      completeSimple: async (...a) => (await streamFn(...a).result()),
    };

    const harness = await Harness.open(storage, { registry, models }, CTX);
    entry.harness = harness;
    const root = await harness.root(CTX, {
      agent: {
        model: { provider: 'mock', modelId: 'mock-director-model' },
        extensions: [readOnlyExt, paidExt, hostExt],
        tools: [mediaOverviewTool, paidSubmitTool, editorTool],
        modelTools: [mediaOverviewTool, paidSubmitTool, editorTool],
        instructions: 'Root director test',
      },
    });
    entry.root = root;

    const sub = await root.submit({ type: 'input', content: '请先审片精剪再合片' }, CTX);
    const settled = await sub.wait(CTX);
    if (settled.status !== 'done') {
      console.error('SETTLED_DEBUG:', JSON.stringify(settled), 'CONTEXT:', JSON.stringify(await root.context(CTX)));
    }
    expect(settled.status).toBe('done');

    // Verify child conversation ran in strict read-only sandbox (NO paidSubmitTool, NO studio_editor_review recursion!)
    expect(inspectedCalls).toEqual(['act1-node']);
    expect(paidGenCalled).toBe(false);
    expect(seenToolNamesPerRequest[1]).toEqual(['media_overview']);
    expect(seenToolNamesPerRequest[1]).not.toContain('canvas_generation_submit');
    expect(seenToolNamesPerRequest[1]).not.toContain('studio_editor_review');

    // Verify log recorded child review and root got the structured cut sheet
    expect(entry.log.some((item) => item.tool === 'studio.editor.review' && !item.isError)).toBe(true);
    const rootCtx = await root.context(CTX);
    const serialized = JSON.stringify(rootCtx);
    expect(serialized).toContain('audioCrossfadeMs: 120');
    expect(serialized).toContain('loop:true');
    expect(root.id).toBe(ROOT_CONVERSATION_ID);

    await harness.close(CTX);
  });

  test('isRootConversation respects forked entry.root.id > 1 and excludes child conversations', () => {
    const forkedEntry = { root: { id: 7 } };
    expect(isRootConversation({ conversationId: 7 }, forkedEntry)).toBe(true);
    expect(isRootConversation({ conversationId: 8 }, forkedEntry)).toBe(false);
    expect(isRootConversation({}, forkedEntry)).toBe(true);
  });

  test('returns isError=true when child conversation settles with non-done status', async () => {
    const CTX = BACKGROUND_CONTEXT;
    const storage = new MemoryStorage();
    const registry = createRegistry();

    const mediaOverviewTool = defineTool({
      name: 'media_overview',
      description: 'Inspect clip',
      parameters: { type: 'object', properties: { nodeId: { type: 'string' } }, required: ['nodeId'] },
      replay: 'safe',
      execute: async (args) => ({ output: [{ type: 'text', text: `ok ${args.nodeId}` }] }),
    });
    const readOnlyExt = defineExtension({ name: 'test.ro.err', tools: [mediaOverviewTool] });
    const entry = { canvasId: 'c-err', sessionLocale: 'zh-CN', turn: { locale: 'zh-CN' }, log: [], harness: null, root: null };
    const spec = createEditorReviewHostTool({
      entry,
      getEditorTools: () => [mediaOverviewTool],
      getEditorExtensions: () => [readOnlyExt],
    });
    let capturedResult = null;
    const editorTool = defineTool({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      replay: 'safe',
      execute: async (args, api, context) => {
        capturedResult = await spec.execute(String(api.taskId), args, context.abortSignal, {
          durableApi: api,
          durableContext: context,
        });
        return { output: capturedResult.content, details: capturedResult.details, isError: Boolean(capturedResult.isError) };
      },
    });
    const hostExt = defineExtension({ name: 'test.host.err', tools: [editorTool] });
    registry.install(readOnlyExt);
    registry.install(hostExt);

    const model = {
      id: 'mock-err',
      name: 'Mock Err',
      api: 'openai-completions',
      provider: 'mock',
      baseUrl: 'http://127.0.0.1:1',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 4096,
    };
    let rootCalls = 0;
    const streamFn = (_model, req) => {
      const sysMsgs = (req.messages || []).filter((m) => m?.role === 'system');
      const sysText = sysMsgs.map((m) => JSON.stringify(m.sections || m.content || '')).join('\n');
      const isEditor = sysText.includes('独立电影剪辑师');
      if (!isEditor && rootCalls === 0) {
        rootCalls += 1;
        return makeStream({
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c-1', name: 'studio_editor_review', arguments: { goal: 'test', nodeIds: ['n1'] } }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: 'toolUse',
          timestamp: Date.now(),
        });
      }
      if (isEditor) {
        // Force child to hit maxTurns (never produces stop, keeps calling tool)
        return makeStream({
          role: 'assistant',
          content: [{ type: 'toolCall', id: `loop-${Date.now()}-${Math.random()}`, name: 'media_overview', arguments: { nodeId: 'n1' } }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: 'toolUse',
          timestamp: Date.now(),
        });
      }
      return makeStream({
        role: 'assistant',
        content: [{ type: 'text', text: '收到剪辑师失败状态' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop',
        timestamp: Date.now(),
      });
    };
    const models = {
      getModel: () => model,
      getAuth: async () => ({ apiKey: 'k' }),
      refresh: async () => {},
      checkAuth: async () => ({ ok: true }),
      getAvailable: () => [model],
      getAvailableOfType: () => [model],
      getAllAvailable: () => [model],
      getAll: () => [model],
      stream: streamFn,
      streamSimple: streamFn,
      complete: async (...a) => (await streamFn(...a).result()),
      completeSimple: async (...a) => (await streamFn(...a).result()),
    };
    const harness = await Harness.open(storage, { registry, models }, CTX);
    entry.harness = harness;
    const root = await harness.root(CTX, {
      agent: {
        model: { provider: 'mock', modelId: 'mock-err' },
        extensions: [readOnlyExt, hostExt],
        tools: [mediaOverviewTool, editorTool],
        modelTools: [mediaOverviewTool, editorTool],
        instructions: 'Root err test',
      },
    });
    entry.root = root;
    const sub = await root.submit({ type: 'input', content: '审片' }, CTX);
    const settled = await sub.wait(CTX);
    expect(settled.status).toBe('done');
    expect(capturedResult?.isError).toBe(true);
    expect(capturedResult?.details?.settledStatus).not.toBe('done');
    expect(entry.log.some((item) => item.tool === 'studio.editor.review' && item.isError === true)).toBe(true);
    await harness.close(CTX);
  });

  test('buildEditorInstructions enforces genre-agnostic objective defect rejection and motivation-based pacing', () => {
    const zh = buildEditorInstructions('zh-CN');
    expect(zh).toContain('客观画质硬伤门禁');
    expect(zh).toContain('REJECT');
    expect(zh).toContain('基于叙事动机');
    expect(zh).toContain('audioCrossfadeMs');

    const en = buildEditorInstructions('en-US');
    expect(en).toContain('Objective Visual Defect Gate');
    expect(en).toContain('REJECT / REGENERATE');
    expect(en).toContain('Motivation-Based Pacing');
    expect(en).toContain('audioCrossfadeMs');
  });
});
