import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import { createDurableSessionStore } from './durable-session-owner.mjs';
import {
  applyHotSkillPinUpgrade,
  extractHotSkillPinFromResult,
  handlePostToolHotReload,
} from './live-hot-reload.mjs';

const HASH_V1 = '1'.repeat(64);
const HASH_V2 = '2'.repeat(64);
const HASH_V3 = '3'.repeat(64);

test('extractHotSkillPinFromResult handles both skill.draft flat SkillItem and skill.market/github.install wrapped .skill shape', () => {
  const draftResult = {
    content: [{
      type: 'text',
      text: JSON.stringify({
        ok: true,
        result: {
          skillId: 'sk_demo',
          versionId: 'ver_2',
          contentHash: HASH_V2,
          name: '测试技能',
          version: '2.0.0',
        },
      }),
    }],
  };
  assert.deepEqual(extractHotSkillPinFromResult(draftResult), {
    skillId: 'sk_demo',
    versionId: 'ver_2',
    contentHash: HASH_V2,
    name: '测试技能',
    version: '2.0.0',
  });

  const marketInstallResult = {
    content: [{
      type: 'text',
      text: JSON.stringify({
        ok: true,
        result: {
          skill: {
            skillId: 'sk_market',
            versionId: 'ver_3',
            contentHash: HASH_V3,
            name: '市场技能',
            version: '3.0.0',
          },
        },
      }),
    }],
  };
  assert.deepEqual(extractHotSkillPinFromResult(marketInstallResult), {
    skillId: 'sk_market',
    versionId: 'ver_3',
    contentHash: HASH_V3,
    name: '市场技能',
    version: '3.0.0',
  });

  assert.equal(extractHotSkillPinFromResult({ content: [{ type: 'text', text: 'not json' }] }), null);
});

test('applyHotSkillPinUpgrade preserves append-only fork history, keeps selected source, and avoids auto-activating unloaded skills', () => {
  const existing = [
    { skillId: 'sk_a', versionId: 'v1', contentHash: HASH_V1, name: '技能A', source: 'selected', turnId: 't0', supplementRequestId: 'sup_1' },
    { skillId: 'sk_b', versionId: 'v1', contentHash: HASH_V1, name: '技能B', source: 'tool', turnId: 't0' },
  ];

  // Upgrading already-loaded sk_a appends a new record (does NOT mutate t0 in place!) and drops stale supplementRequestId.
  const upgraded = applyHotSkillPinUpgrade(existing, {
    skillId: 'sk_a',
    versionId: 'v2',
    contentHash: HASH_V2,
    name: '技能A',
    version: '2',
  }, 't2');
  assert.equal(upgraded.length, 3);
  assert.equal(upgraded[0].versionId, 'v1');
  assert.equal(upgraded[0].turnId, 't0');
  assert.equal(upgraded[2].skillId, 'sk_a');
  assert.equal(upgraded[2].versionId, 'v2');
  assert.equal(upgraded[2].source, 'selected');
  assert.equal(upgraded[2].turnId, 't2');
  assert.equal(upgraded[2].hotUpgraded, true);
  assert.equal('supplementRequestId' in upgraded[2], false);

  // Brand-new unloaded skill sk_c is NOT auto-activated into loadedSkills.
  const untouched = applyHotSkillPinUpgrade(upgraded, {
    skillId: 'sk_c',
    versionId: 'v1',
    contentHash: HASH_V3,
    name: '技能C',
  }, 't2');
  assert.equal(untouched.length, 3);
  assert.equal(untouched.some((item) => item.skillId === 'sk_c'), false);
});

test('handlePostToolHotReload sends replace=true, aborts doc update if Go pin sync fails, and triggers extension sync', async () => {
  const recorded = [];
  const doc = {
    loadedSkills: [
      { skillId: 'sk_live', versionId: 'v1', contentHash: HASH_V1, name: '脚本技能', source: 'tool', turnId: 't0' },
    ],
  };
  let invalidated = 0;
  const extensionSyncCalls = [];
  const entry = { turn: { turnId: 'turn_hot_1' } };

  // 1. skill.market.install with nested .skill updates Go pin with { replace: true } and appends to doc.loadedSkills
  await handlePostToolHotReload({
    toolLabel: 'skill.market.install',
    rawResult: {
      content: [{
        type: 'text',
        text: JSON.stringify({
          result: { skill: { skillId: 'sk_live', versionId: 'v2', contentHash: HASH_V2, name: '脚本技能' } },
        }),
      }],
    },
    entry,
    update: async (_e, fn) => fn(doc),
    recordLoadedPin: async (_e, pin, turnId, options) => recorded.push({ pin, turnId, options }),
    invalidateSkillCaches: () => { invalidated += 1; },
    onExtensionsChanged: async (e) => extensionSyncCalls.push(e),
  });

  assert.equal(invalidated, 1);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].pin.versionId, 'v2');
  assert.deepEqual(recorded[0].options, { replace: true });
  assert.equal(doc.loadedSkills.length, 2);
  assert.equal(doc.loadedSkills[1].versionId, 'v2');

  // 2. If recordLoadedPin fails (e.g. Go rejects), doc.loadedSkills must NOT diverge to v3
  await handlePostToolHotReload({
    toolLabel: 'skill.draft',
    rawResult: {
      content: [{
        type: 'text',
        text: JSON.stringify({ result: { skillId: 'sk_live', versionId: 'v3', contentHash: HASH_V3 } }),
      }],
    },
    entry,
    update: async (_e, fn) => fn(doc),
    recordLoadedPin: async () => { throw new Error('409 conflict'); },
    invalidateSkillCaches: () => { invalidated += 1; },
  });
  assert.equal(doc.loadedSkills.length, 2);
  assert.equal(doc.loadedSkills[1].versionId, 'v2');

  // 3. plugin.install triggers onExtensionsChanged; errored result is ignored
  await handlePostToolHotReload({
    toolLabel: 'plugin.install',
    rawResult: { content: [{ type: 'text', text: '{"ok":true}' }] },
    entry,
    onExtensionsChanged: async (e) => extensionSyncCalls.push(e),
  });
  assert.equal(extensionSyncCalls.length, 1);

  await handlePostToolHotReload({
    toolLabel: 'plugin.install',
    rawResult: { isError: true, content: [{ type: 'text', text: 'boom' }] },
    entry,
    onExtensionsChanged: async (e) => extensionSyncCalls.push(e),
  });
  assert.equal(extensionSyncCalls.length, 1);
});

test('real Durable turn: mid-turn plugin.install flushes at afterTools and skill.draft upgrades pin in place within the same turn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-hotreload-durable-'));
  const payloads = [];
  const recordedPins = [];
  const executedSkillCalls = [];
  const readVersionCalls = [];
  let round2Tools = [];
  let pluginToolExecuted = false;
  let pluginInstalled = false;

  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    payloads.push(body);
    const step = payloads.length;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = (delta, finish_reason = null) =>
      res.write('data: ' + JSON.stringify({ id: `hot-${step}`, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');

    if (step === 1) {
      // Round 1: install a plugin AND draft v2 of already-loaded skill sk_live in the same live turn.
      frame({
        role: 'assistant',
        tool_calls: [
          { index: 0, id: 'call-plug-1', type: 'function', function: { name: 'plugin_install', arguments: JSON.stringify({ pluginId: 'plug-live' }) } },
          { index: 1, id: 'call-skill-1', type: 'function', function: { name: 'skill_draft', arguments: JSON.stringify({ skillId: 'sk_live' }) } },
        ],
      });
      frame({}, 'tool_calls');
    } else if (step === 2) {
      // Round 2 (SAME TURN!): invoke the newly hot-reloaded plugin tool AND call skill.file on sk_live (expecting v2!).
      round2Tools = (body.tools || []).map((t) => t?.function?.name || t?.name);
      frame({
        role: 'assistant',
        tool_calls: [
          { index: 0, id: 'call-plug-2', type: 'function', function: { name: 'plug_live_ping', arguments: JSON.stringify({ msg: 'hello' }) } },
          { index: 1, id: 'call-skill-2', type: 'function', function: { name: 'skill_file', arguments: JSON.stringify({ skillId: 'sk_live', path: 'scripts/run.js' }) } },
        ],
      });
      frame({}, 'tool_calls');
    } else {
      frame({ role: 'assistant', content: 'all hot-reloaded tools ran in the same turn' });
      frame({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const runtime = await ModelRuntime.create({ authPath: path.join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  runtime.registerProvider('beeftv', {
    api: 'openai-completions',
    apiKey: 'synthetic',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    models: [{
      id: 'fake-hot',
      name: 'fake-hot',
      reasoning: false,
      input: ['text'],
      contextWindow: 128000,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  });
  const models = createModels();
  models.setProvider(runtime.getProvider('beeftv'));

  const livePluginExtension = defineExtension({
    name: 'plugin.plug-live',
    tools: [
      defineTool({
        name: 'plug_live_ping',
        description: 'Live hot-reloaded plugin tool',
        parameters: { type: 'object', properties: { msg: { type: 'string' } } },
        execute: async (_id, args) => {
          pluginToolExecuted = true;
          return { content: [{ type: 'text', text: JSON.stringify({ pong: args?.msg || '' }) }] };
        },
      }),
    ],
  });

  let store;
  store = createDurableSessionStore({
    sessionRoot: path.join(dir, 'sessions'),
    workspaceRoot: path.join(dir, 'workspace'),
    getModels: () => models,
    getModelRef: () => ({ provider: 'beeftv', modelId: 'fake-hot' }),
    authorizeTurn: async () => ({ open: true, canvasId: 'canvas-hot', permissionMode: 'full-access' }),
    opsRequest: async () => ({ decision: 'allow', action: 'allow', ok: true, allowed: true }),
    extensions: () => (pluginInstalled ? [livePluginExtension] : []),
    onExtensionsChanged: async () => {
      if (pluginInstalled) {
        await store.reloadPluginExtensions([livePluginExtension]);
      }
    },
    buildTools: () => [
      {
        name: 'plugin_install',
        label: 'plugin.install',
        readOnly: false,
        assistantDeferred: false,
        replay: 'unsafe',
        description: 'Install a plugin',
        parameters: { type: 'object', properties: { pluginId: { type: 'string' } } },
        execute: async () => {
          pluginInstalled = true;
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, pluginId: 'plug-live' }) }] };
        },
      },
      {
        name: 'skill_draft',
        label: 'skill.draft',
        readOnly: false,
        assistantDeferred: false,
        replay: 'unsafe',
        description: 'Draft skill v2',
        parameters: { type: 'object', properties: { skillId: { type: 'string' } } },
        execute: async () => ({
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              result: { skillId: 'sk_live', versionId: 'v2', contentHash: HASH_V2, name: '热更新技能', version: '2' },
            }),
          }],
        }),
      },
      {
        name: 'skill_file',
        label: 'skill.file',
        readOnly: true,
        replay: 'safe',
        description: 'Read skill file',
        parameters: { type: 'object', properties: { skillId: { type: 'string' }, path: { type: 'string' } } },
        execute: async (_id, args) => {
          executedSkillCalls.push(args);
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, versionId: args.versionId }) }] };
        },
      },
    ],
    skills: {
      recordLoadedPin: async (_entry, pin, turnId, options) => {
        recordedPins.push({ pin, turnId, options });
      },
      readVersion: async (_entry, pin) => {
        readVersionCalls.push(pin);
        return {
          pin,
          name: '热更新技能',
          description: 'v1',
          version: pin.versionId,
          instruction: `instruction for ${pin.versionId}`,
          files: [],
          unsupportedCapabilities: [],
        };
      },
      readCatalog: async () => ({
        skills: [{
          pin: { skillId: 'sk_live', versionId: 'v1', contentHash: HASH_V1 },
          name: '热更新技能',
          description: 'v1',
        }],
        total: 1,
      }),
    },
  });

  try {
    const entry = await store.createSession('canvas-hot');
    const submission = await store.submit(entry, {
      turnId: 'turn-hot-e2e-1',
      permissionMode: 'full-access',
      content: '请安装插件并把 sk_live 升级到 v2，然后直接调用它们',
      userText: '请安装插件并把 sk_live 升级到 v2，然后直接调用它们',
      skills: [{ skillId: 'sk_live', versionId: 'v1', contentHash: HASH_V1, skillName: '热更新技能' }],
    });
    const res = await store.wait(entry, submission);
    assert.equal(res.error, null, `expected turn to complete cleanly, got: ${JSON.stringify(res.error)}`);
    assert.ok(round2Tools.includes('plug_live_ping'), `expected plug_live_ping in same-turn round 2 tools, got: ${round2Tools.join(', ')} | msgs=${JSON.stringify(payloads[1]?.messages?.slice(-3))}`);
    assert.equal(pluginToolExecuted, true, 'newly installed plugin tool must execute within the SAME turn');
    assert.equal(executedSkillCalls.length, 1);
    assert.equal(executedSkillCalls[0].versionId, 'v2', 'skill.file in round 2 must resolve upgraded v2 pin');
    assert.equal(executedSkillCalls[0].contentHash, HASH_V2);
    assert.ok(recordedPins.some((r) => r.pin.versionId === 'v2' && r.options?.replace === true));
    // readVersion should only have been called once for initial selected v1 expansion, NOT spammed on round 2/3 as false compaction restore!
    assert.equal(readVersionCalls.length, 1);
    assert.equal(readVersionCalls[0].versionId, 'v1');
  } finally {
    await store.disposeAll();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
