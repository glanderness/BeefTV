import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { assertPiRuntimeCompatibility } from './pi-runtime-compat.mjs';
import { awaitBusinessTasks, isToolPark } from './await-business-tasks.mjs';
import { createDurableSessionStore } from './durable-session-owner.mjs';
import { BusinessTaskSettled } from './durable-signals.mjs';

const RESULT_FIELDS = ['output', 'structuredOutput', 'isError', 'details', 'diagnostics', 'usage', 'control'];

describe('pi-runtime-compat version guard & Pi 1.12.0 ToolPark contract', () => {
  test('succeeds against current agent-host package.json and installed 1.12.0 node_modules', () => {
    expect(assertPiRuntimeCompatibility()).toEqual({ ok: true });
  });

  test('throws PI_RUNTIME_VERSION_MISMATCH when installed version is stale', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-pi-compat-'));
    try {
      const fakePkg = path.join(dir, 'package.json');
      const staleInstalled = path.join(dir, 'stale-durable.json');
      const goodInstalled = path.join(dir, 'good.json');
      fs.writeFileSync(fakePkg, JSON.stringify({
        dependencies: {
          '@earendil-works/pi-durable': '1.12.0',
          '@earendil-works/pi-coding-agent': '1.12.0',
          '@earendil-works/pi-ai': '1.12.0',
          '@earendil-works/chord': '1.12.0',
        },
      }));
      fs.writeFileSync(staleInstalled, JSON.stringify({ version: '1.6.0' }));
      fs.writeFileSync(goodInstalled, JSON.stringify({ version: '1.12.0' }));

      let caught = null;
      try {
        assertPiRuntimeCompatibility({
          packageJsonPath: fakePkg,
          resolvePackageJsonPath: (pkg) => (pkg === '@earendil-works/pi-durable' ? staleInstalled : goodInstalled),
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).not.toBeNull();
      expect(caught.code).toBe('PI_RUNTIME_VERSION_MISMATCH');
      expect(caught.message).toContain('@earendil-works/pi-durable');
      expect(caught.message).toContain('1.12.0');
      expect(caught.message).toContain('1.6.0');
      expect(caught.message).toContain('bun install --frozen-lockfile');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('awaitBusinessTasks returns Pi 1.12.0 ToolPark shape and truly parks/wakes inside real Harness ToolTask', async () => {
    // 1. Direct shape check against Pi 1.12.0 parks.js invariants
    const directPark = await awaitBusinessTasks(
      { result: { taskIds: ['t-shape'], canvasId: 'c1' } },
      {
        canvasId: 'c1',
        sessionId: 'durable:shape',
        durableApi: {
          taskId: 1,
          now: () => 1000,
          checkpoint: undefined,
          wake: undefined,
          async memo(_k, val) { return arguments.length >= 3 ? val : undefined; },
          async readSignal() { return undefined; },
        },
        durableContext: {},
        opsRequest: async (_m, reqPath) => {
          if (reqPath === '/assistant/runtime/task-waits') return { registered: true };
          return { result: { id: 't-shape', status: 'running', outputs: [] } };
        },
      },
    );
    expect(isToolPark(directPark)).toBe(true);
    expect(directPark.kind).toBe('sleep');
    expect(directPark.signals).toEqual([BusinessTaskSettled.key('t-shape')]);
    for (const field of RESULT_FIELDS) {
      expect(field in directPark).toBe(false);
    }

    // 2. End-to-end inside a real @earendil-works/pi-durable 1.12.0 Harness ToolTask
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-pi-park-contract-'));
    let settled = false;
    let modelStep = 0;
    const seenToolResults = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.json();
        modelStep += 1;
        for (const msg of body.messages || []) {
          if (msg.role === 'tool') seenToolResults.push(msg.content);
        }
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            const send = (delta, finish_reason = null) => {
              controller.enqueue(enc.encode(`data: ${JSON.stringify({
                id: `c-${modelStep}`,
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta, finish_reason }],
              })}\n\n`));
            };
            if (modelStep === 1) {
              send({
                role: 'assistant',
                tool_calls: [{ index: 0, id: 'tc-park-1', type: 'function', function: { name: 'canvas_generation_submit', arguments: '{}' } }],
              });
              send({}, 'tool_calls');
            } else {
              send({ role: 'assistant', content: '生成已唤醒完成' });
              send({}, 'stop');
            }
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    let store;
    try {
      const runtime = await ModelRuntime.create({ authPath: path.join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
      runtime.registerProvider('beeftv', {
        api: 'openai-completions',
        apiKey: 'synthetic',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        models: [{ id: 'm', name: 'm', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
      });
      const models = createModels();
      models.setProvider(runtime.getProvider('beeftv'));
      store = createDurableSessionStore({
        sessionRoot: path.join(dir, 'sessions'),
        workspaceRoot: path.join(dir, 'workspace'),
        getModels: () => models,
        getModelRef: () => ({ provider: 'beeftv', modelId: 'm' }),
        precheckTool: async () => ({ decision: 'allow' }),
        authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode: 'canvas' }),
        settings: { retry: { maxRetries: 0 } },
        buildTools: () => [{
          name: 'canvas_generation_submit',
          label: 'canvas.generation.submit',
          category: 'generate',
          readOnly: false,
          replay: 'safe',
          description: 'Submit and park',
          parameters: { type: 'object', properties: {} },
          execute: async (_id, _args, signal, extra) => {
            const res = await awaitBusinessTasks(
              { result: { taskIds: ['task-real-1'], canvasId: 'c1' } },
              {
                canvasId: 'c1',
                sessionId: 'durable:real',
                signal,
                durableApi: extra.durableApi,
                durableContext: extra.durableContext,
                onProgress: extra.reportProgress,
                opsRequest: async (_m, reqPath) => {
                  if (reqPath === '/assistant/runtime/task-waits') return { registered: true };
                  if (reqPath === '/assistant/runtime/task-waits/cancel') return { cancelled: true };
                  return settled
                    ? { result: { id: 'task-real-1', status: 'succeeded', outputs: [{ resourceId: 'res-real-1' }] } }
                    : { result: { id: 'task-real-1', status: 'running', outputs: [] } };
                },
              },
            );
            if (isToolPark(res)) return res;
            return { content: [{ type: 'text', text: JSON.stringify(res) }] };
          },
        }],
      });
      const entry = await store.createSession('c1');
      const sub = await store.submit(entry, { turnId: 't-real', requestId: 'r-real', content: '生成并等待' });
      const waitPromise = store.wait(entry, sub);

      const deadline = Date.now() + 5000;
      let hist = null;
      while (Date.now() < deadline) {
        hist = await store.history('c1', entry.sessionId);
        if (hist.active?.parked === true) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(hist?.active?.parked).toBe(true);
      expect(modelStep).toBe(1);

      settled = true;
      const delivered = await store.deliverSignal('c1', entry.sessionId, {
        signal: 'business_task_settled',
        key: 'task-real-1',
        value: { taskId: 'task-real-1', status: 'succeeded', state: 'completed' },
      });
      expect(delivered.ok).toBe(true);
      expect(delivered.result).toBe('delivered');

      const record = await waitPromise;
      expect(record.error).toBeNull();
      expect(record.reply).toBe('生成已唤醒完成');
      expect(seenToolResults.length).toBeGreaterThan(0);
      expect(seenToolResults[0]).toContain('res-real-1');
    } finally {
      await store?.disposeAll();
      server.stop(true);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
