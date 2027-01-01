// Skills follow Pi-native STATE.loadedSkills across turns, compaction, and restart;
// runtime loads persist pins via recordLoadedPin (POST /assistant/runtime/turns/:turnId/skill-pins).
// Local fake model only; no paid calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { BACKGROUND_CONTEXT as CTX } from '@earendil-works/chord/context';
import { CompactionTask, defineDoc, defineExtension, hook } from '@earendil-works/pi-durable';
import { agentThinkingLevel, createDurableSessionStore } from '../durable-session-owner.mjs';
import { fixtureSkillContext } from './skill-context-fixture.mjs';
import { createOperationBridge } from '../operation-bridge.mjs';

const STATE = defineDoc({ kind: 'beeftv.host', version: 1, scope: 'session', initial: () => ({}), checkpointWhen: () => true });
const hash = (c) => c.repeat(64);
const batches = { skillId: 'batches', versionId: 'v1', contentHash: hash('a') };
const landscape = { skillId: 'landscape', versionId: 'v1', contentHash: hash('b') };
const catalogOnly = { skillId: 'catalog-only', versionId: 'v3', contentHash: hash('c') };
const bodies = {
  batches: { name: '短剧资产分批', description: '先出角色，再出场景', instruction: '第一步：只做 4 张竖版角色图，做完停下等确认。第二步：场景图。' },
  landscape: { name: '横版改写', description: '改为横版', instruction: '所有画面改为 16:9 横版。' },
  'catalog-only': { name: '采访切片', description: '保留采访原话', instruction: '按原话切出三个镜头。' },
};
const resourceFor = (pin) => ({ pin, ...bodies[pin.skillId], version: pin.versionId.slice(1), files: [], unsupportedCapabilities: [] });

async function skillFixture(directory, { thinkingLevel, script = () => null, gate = async () => {}, authorizationGate = async () => {}, versionGate = () => {}, lossy = false, catalogItems = [batches, catalogOnly], buildTools = () => [] } = {}) {
  const payloads = [], reads = [], catalogs = [], recordedPins = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); payloads.push(body);
    await gate(body, payloads.length);
    const tool = script(body, payloads.length);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    if (tool) frame({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${payloads.length}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] });
    else frame({ role: 'assistant', content: `reply ${payloads.length}` });
    frame({}, tool ? 'tool_calls' : 'stop'); res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const runtime = await ModelRuntime.create({ authPath: path.join(directory, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  runtime.registerProvider('beeftv', {
    api: 'openai-completions',
    apiKey: 'synthetic',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    models: [{ id: 'thinker', name: 'thinker', reasoning: true, input: ['text'], contextWindow: 200000, maxTokens: 16384, compat: { supportsReasoningEffort: true }, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
  const models = createModels(); models.setProvider(runtime.getProvider('beeftv'));
  const contexts = fixtureSkillContext(directory);
  const store = createDurableSessionStore({
    sessionRoot: path.join(directory, 'sessions'),
    workspaceRoot: path.join(directory, 'workspace'),
    getModels: () => models,
    getModelRef: () => ({ provider: 'beeftv', modelId: 'thinker' }),
    buildTools,
    authorizeTurn: async (input) => (await authorizationGate(input)) || { open: true, canvasId: 'canvas', permissionMode: 'canvas' },
    settings: { retry: { maxRetries: 0 }, compaction: { enabled: false, keepRecentTokens: 100, reserveTokens: 2048, backgroundTokens: 0 } },
    extensions: () => (lossy ? [defineExtension({ name: 'fixture.lossy-summary', hooks: [hook(CompactionTask, { beforeCompact: async () => ({ kind: 'summary', summary: 'Earlier planning is complete.' }) })] })] : []),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    skills: {
      recordLoadedPin: async (entry, pin, turnId) => {
        recordedPins.push({ sessionId: entry.sessionId, pin, turnId });
        return contexts.recordLoadedPin(entry, pin, turnId);
      },
      readVersion: async (_entry, pin, _signal, turnId) => { reads.push({ pin, turnId }); return versionGate(pin) || resourceFor(pin); },
      readCatalog: async (_entry, _signal, _turnId, query = {}) => {
        catalogs.push(query);
        const filtered = catalogItems.filter((pin) => !query.id || pin.skillId === query.id);
        return { skills: filtered.slice(0, 50).map((pin) => ({ pin, name: bodies[pin.skillId]?.name || pin.skillId, description: bodies[pin.skillId]?.description || 'method' })), total: filtered.length };
      },
    },
  });
  return {
    store, payloads, reads, catalogs, recordedPins, contexts,
    async close() { await store.disposeAll(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

const text = (message) => (typeof message.content === 'string' ? message.content : (message.content || []).map((part) => part.text || '').join(''));
const userText = (payload) => payload.messages.filter((m) => m.role === 'user').map(text).join('\n');
const systemText = (payload) => payload.messages.filter((m) => m.role === 'system' || m.role === 'developer').map(text).join('\n');
const count = (haystack, needle) => haystack.split(needle).length - 1;
const temp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `beeftv-skills-${name}-`));
const loadedSkillsOf = async (entry) => ((await entry.harness.snapshot(STATE, CTX))?.loadedSkills || []);

test('active rules live in STATE.loadedSkills with zero Go reads on normal turns and survive restart', { timeout: 60000 }, async () => {
  const directory = temp('transcript');
  let fixture;
  try {
    fixture = await skillFixture(directory);
    const entry = await fixture.store.createSession('canvas');
    const first = await fixture.store.submit(entry, { turnId: 'turn-1', content: '按技能做角色图', userText: '按技能做角色图', skills: [{ ...batches, skillName: '短剧资产分批' }] });
    assert.equal((await fixture.store.wait(entry, first)).error, null);
    const one = fixture.payloads.at(-1);
    assert.match(userText(one), /<skill name="短剧资产分批" version="1" skillId="batches"/);
    assert.match(userText(one), /第一步：只做 4 张竖版角色图[\s\S]*<\/skill>\n\n按技能做角色图/);
    assert.doesNotMatch(systemText(one), /beeftv_active_skills/, 'system header must not carry active_skills');
    assert.match(systemText(one), /<instructions>[\s\S]*<beeftv_skill_catalog>[\s\S]*<available_skills>[\s\S]*<id>catalog-only<\/id>/);
    assert.equal(fixture.reads.length, 1, 'initial explicit selection reads version once without duplicate per-request guard reads');
    const beforeRetry = fixture.reads.length;
    const retry = await fixture.store.submit(entry, { turnId: 'turn-1', content: '按技能做角色图', userText: '按技能做角色图', skills: [batches] });
    assert.equal(retry.id, first.id); assert.equal(fixture.reads.length, beforeRetry);
    await assert.rejects(fixture.store.submit(entry, { turnId: 'turn-1', content: '按技能做角色图', userText: '按技能做角色图', skills: [landscape] }), /submission_request_conflict/);

    const second = await fixture.store.submit(entry, { turnId: 'turn-2', content: 'A', userText: 'A' });
    assert.equal((await fixture.store.wait(entry, second)).error, null);
    const two = fixture.payloads.at(-1);
    assert.equal(count(userText(two), '第一步：只做 4 张竖版角色图'), 1);
    assert.equal(systemText(two), systemText(one), 'system prompt must stay byte-stable between turns');
    assert.equal(fixture.reads.length, beforeRetry, 'normal continuation turn performs zero Go skill reads when block is visible');

    const history = await fixture.store.history('canvas', entry.sessionId);
    assert.deepEqual(history.turns.map((turn) => turn.userText), ['按技能做角色图', 'A']);
    assert(!JSON.stringify(history).includes('<skill'), 'history must show only the user text');
    assert.equal(history.turns[0].skills[0].skillId, 'batches');
    const listed = await fixture.store.listCanvasSessions('canvas');
    assert.equal(listed[0].title, '按技能做角色图');

    await fixture.close();
    fixture = await skillFixture(directory);
    const restored = await fixture.store.ensureSession('canvas', entry.sessionId);
    const third = await fixture.store.submit(restored, { turnId: 'turn-3', content: '重新选了同一个技能', userText: '重新选了同一个技能', skills: [batches] });
    assert.equal((await fixture.store.wait(restored, third)).error, null);
    const three = fixture.payloads.at(-1);
    assert.equal(fixture.reads.length, 1, 'reselect re-reads once after restart');
    assert.equal(count(userText(three), '第一步：只做 4 张竖版角色图'), 2, 'fresh explicit request expands the pin again');
  } finally { await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a skill selected with a supplement joins the transcript once', { timeout: 60000 }, async () => {
  const directory = temp('supplement');
  let fixture, release, arrived;
  const held = new Promise((resolve) => { release = resolve; });
  const first = new Promise((resolve) => { arrived = resolve; });
  try {
    fixture = await skillFixture(directory, { gate: async (_body, index) => { if (index === 1) { arrived(); await held; } } });
    const entry = await fixture.store.createSession('canvas');
    const submission = await fixture.store.submit(entry, { turnId: 'turn-1', content: '做角色图', userText: '做角色图' });
    await first;
    await fixture.store.supplement(entry, { requestId: 'wide', content: '改成横版', input: { message: '改成横版', attachments: [], skills: [landscape] } });
    await assert.rejects(fixture.store.supplement(entry, { requestId: 'wide', content: '改成横版', input: { message: '改成横版', skills: [batches] } }), /submission_request_conflict/);
    await fixture.store.supplement(entry, { requestId: 'wide', content: '改成横版', input: { message: '改成横版', attachments: [], skills: [landscape] } });
    release();
    const record = await fixture.store.wait(entry, submission);
    assert.equal(record.error, null);
    assert.deepEqual(record.supplements, ['改成横版']);
    const last = fixture.payloads.at(-1);
    assert.equal(count(userText(last), '所有画面改为 16:9 横版。'), 1);
    assert.match(userText(last), /<\/skill>\n\n改成横版/);
    assert.equal(fixture.reads.length, 1);
    assert(!JSON.stringify(record).includes('<skill'));
  } finally { await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('recovering reuses the single stored expanded input without duplicate skill reads', { timeout: 60000 }, async () => {
  const directory = temp('recover');
  let fixture, arrived;
  const first = new Promise((resolve) => { arrived = resolve; });
  try {
    fixture = await skillFixture(directory, { gate: async () => { arrived(); await new Promise(() => {}); } });
    const entry = await fixture.store.createSession('canvas');
    await fixture.store.submit(entry, { turnId: 'turn-1', content: '做角色图', userText: '做角色图', skills: [batches] });
    await first;
    assert.equal(fixture.reads.length, 1);
    await fixture.close();
    fixture = await skillFixture(directory);
    const restored = await fixture.store.ensureSession('canvas', entry.sessionId);
    const submission = await fixture.store.recover(restored);
    const record = await fixture.store.wait(restored, submission);
    assert.equal(record.error, null, JSON.stringify(record));
    assert.equal(fixture.reads.length, 0, 'recovery trusts visible expanded block in transcript');
    assert.equal(count(userText(fixture.payloads.at(-1)), '第一步：只做 4 张竖版角色图'), 1);
    assert.equal(record.userText, '做角色图');
  } finally { await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('skill_load loads an advertised skill into the transcript and persists its pin in Go', { timeout: 60000 }, async () => {
  const directory = temp('load');
  let fixture;
  try {
    fixture = await skillFixture(directory, { script: (body) => (body.messages.some((m) => m.role === 'tool') ? null : { name: 'skill_load', args: { id: 'catalog-only' } }) });
    const entry = await fixture.store.createSession('canvas');
    const first = await fixture.store.submit(entry, { turnId: 'turn-1', content: '帮我切采访', userText: '帮我切采访' });
    assert.equal((await fixture.store.wait(entry, first)).error, null);
    assert.equal(fixture.recordedPins.length, 1);
    assert.equal(fixture.recordedPins[0].pin.skillId, 'catalog-only');
    assert.equal(fixture.recordedPins[0].turnId, 'turn-1');
    assert(fixture.payloads[0].tools.some((tool) => tool.function?.name === 'skill_load'));
    const result = fixture.payloads[1].messages.find((m) => m.role === 'tool');
    assert.match(text(result), /<skill name="采访切片" version="3" skillId="catalog-only"[\s\S]*按原话切出三个镜头。/);
    assert(fixture.reads.every((read) => read.pin.skillId === 'catalog-only'));
    const loaded = await loadedSkillsOf(entry);
    assert.deepEqual(loaded.map((item) => item.skillId), ['catalog-only']);
    const readCount = fixture.reads.length;
    const second = await fixture.store.submit(entry, { turnId: 'turn-2', content: '继续', userText: '继续', skills: [catalogOnly] });
    assert.equal((await fixture.store.wait(entry, second)).error, null);
    assert(fixture.reads.length > readCount);
    assert.equal(count(userText(fixture.payloads.at(-1)), '按原话切出三个镜头。'), 1);
  } finally { await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('lossy official compaction restores active rules locally-first from STATE.loadedSkills', { timeout: 60000 }, async () => {
  const directory = temp('compaction');
  let fixture;
  try {
    fixture = await skillFixture(directory, { lossy: true });
    const entry = await fixture.store.createSession('canvas');
    const turn = async (id, content, selected = []) => {
      const submission = await fixture.store.submit(entry, { turnId: id, content, userText: content, skills: selected });
      const record = await fixture.store.wait(entry, submission); assert.equal(record.error, null, JSON.stringify(record));
      return fixture.payloads.at(-1);
    };
    await turn('one', '先做角色', [batches]);
    assert.equal(fixture.reads.length, 1);
    await turn('two', 'padding '.repeat(800));
    await turn('three', 'more '.repeat(800));
    assert.equal(fixture.reads.length, 1, 'uncompacted turns perform zero Go skill reads');
    const task = await entry.root.compact(undefined, CTX);
    assert.equal((await entry.harness.waitForTask(task, CTX)).state.outcome.status, 'completed');
    const after = await turn('four', '继续');
    assert.match(userText(after), /第一步：只做 4 张竖版角色图/);
    assert(fixture.reads.length >= 2, 'dropped skill block is re-fetched from Go after lossy compaction');
  } finally { await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('Stop during skill loading rolls back local loadedSkills without calling Go', { timeout: 60000 }, async () => {
  const directory = temp('stop-loading');
  let fixture, release, arrived;
  const held = new Promise((resolve) => { release = resolve; });
  const reading = new Promise((resolve) => { arrived = resolve; });
  try {
    fixture = await skillFixture(directory, { versionGate: (pin) => (pin.skillId === 'batches' ? (arrived(), held.then(() => resourceFor(pin))) : undefined) });
    const entry = await fixture.store.createSession('canvas');
    const seed = await fixture.store.submit(entry, { turnId: 'seed', content: '先用横版', skills: [landscape] });
    await fixture.store.wait(entry, seed);
    const pending = fixture.store.submit(entry, { turnId: 'stopped', requestId: 'stopped', content: '用分批技能', skills: [batches] });
    await reading; await fixture.store.cancelRequest('canvas', entry.sessionId, 'stopped'); release();
    assert.equal(await pending, null);
    assert.deepEqual((await loadedSkillsOf(entry)).map((item) => item.skillId), ['landscape']);
    const next = await fixture.store.submit(entry, { turnId: 'next', content: '继续' });
    await fixture.store.wait(entry, next);
    assert.match(userText(fixture.payloads.at(-1)), /16:9 横版/);
    assert.doesNotMatch(JSON.stringify(fixture.payloads.at(-1).messages), /第一步：只做 4 张竖版角色图/);
  } finally { release?.(); await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('skill_load can resolve the exact installed id beyond the fifty-item prompt catalog', { timeout: 60000 }, async () => {
  const directory = temp('catalog-pages');
  let fixture;
  const late = { skillId: 'late-skill', versionId: 'v1', contentHash: hash('d') };
  bodies['late-skill'] = { name: '第六十一个技能', description: 'late method', instruction: 'LATE_PIN_RULE' };
  try {
    const catalogItems = [...Array.from({ length: 60 }, (_, i) => ({ skillId: `padding-${i}`, versionId: 'v1', contentHash: hash('e') })), late];
    fixture = await skillFixture(directory, { catalogItems, script: (body) => (body.messages.some((m) => m.role === 'tool') ? null : { name: 'skill_load', args: { id: late.skillId } }) });
    const entry = await fixture.store.createSession('canvas');
    const submission = await fixture.store.submit(entry, { turnId: 'one', content: '加载 late-skill' });
    assert.equal((await fixture.store.wait(entry, submission)).error, null);
    assert(fixture.catalogs.some((query) => query.id === late.skillId), 'missing id must query Go before truncation');
    assert.match(systemText(fixture.payloads[0]), /共安装 61 个技能/);
    assert.match(JSON.stringify(fixture.payloads.at(-1).messages), /LATE_PIN_RULE/);
  } finally { await fixture?.close(); delete bodies['late-skill']; fs.rmSync(directory, { recursive: true, force: true }); }
});

for (const mode of ['transport_closed', 'scope_denied']) test(`authorization ${mode} is not reported as a missing skill`, { timeout: 30000 }, async () => {
  const directory = temp(`authorization-${mode}`);
  let fixture, denied = false;
  const authority = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    if (denied) res.writeHead(403).end(JSON.stringify({ code: 403, reason: 'scope_denied' }));
    else res.end(JSON.stringify({ code: 0, data: {} }));
  });
  await new Promise((resolve) => authority.listen(0, '127.0.0.1', resolve));
  const bridge = createOperationBridge({ opsUrl: `http://127.0.0.1:${authority.address().port}`, hostToken: 'synthetic' });
  try {
    fixture = await skillFixture(directory, {
      authorizationGate: () => bridge.opsRequest('GET', '/assistant/runtime/turns/turn'),
      gate: async (_body, call) => {
        if (call !== 1) return;
        if (mode === 'transport_closed') {
          authority.closeAllConnections(); await new Promise((resolve) => authority.close(resolve));
        } else denied = true;
      },
      script: (_body, call) => (call === 1 ? { name: 'plan_update', args: { items: [{ id: 'one', title: 'Synthetic completed operation', status: 'doing' }] } } : null),
    });
    const entry = await fixture.store.createSession('canvas');
    const submission = await fixture.store.submit(entry, { turnId: 'turn', requestId: 'request', content: 'Synthetic task' });
    const record = await fixture.store.wait(entry, submission);
    const reason = mode === 'transport_closed' ? 'turn_authorization_unavailable' : 'scope_denied';
    assert.equal(record.errorReason, reason);
    assert.equal(record.cancelled, false);
    assert.equal(fixture.payloads.length, 1);
    assert.equal(record.toolCalls.filter((tool) => tool.tool === 'plan.update' && !tool.isError).length, 0);
    assert.equal((await fixture.store.history('canvas', entry.sessionId)).turns[0].errorReason, reason);
  } finally {
    await fixture?.close(); authority.closeAllConnections();
    if (authority.listening) await new Promise((resolve) => authority.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('official close interrupts live work and explicit recovery keeps completed tools', { timeout: 30000 }, async () => {
  const directory = temp('close-live');
  let fixture, release, started;
  const pending = new Promise((resolve) => { release = resolve; });
  const dispatched = new Promise((resolve) => { started = resolve; });
  try {
    fixture = await skillFixture(directory, {
      gate: async (_body, call) => { if (call === 2) { started(); await pending; } },
      script: (_body, call) => (call === 1 ? { name: 'plan_update', args: { items: [{ id: 'one', title: 'Synthetic committed step', status: 'doing' }] } } : null),
    });
    const entry = await fixture.store.createSession('canvas');
    await fixture.store.submit(entry, { turnId: 'interrupted-turn', requestId: 'interrupted-request', content: 'Synthetic task' });
    await dispatched;
    const start = Date.now();
    await fixture.store.disposeAll();
    assert(Date.now() - start < 3000);
    assert.equal(fixture.payloads.length, 2);
    const sessionId = entry.sessionId;
    release(); await fixture.close();
    fixture = await skillFixture(directory);
    const history = await fixture.store.history('canvas', sessionId);
    assert.equal(history.active?.requestId, 'interrupted-request');
    assert.equal(history.turns.length, 0);
    assert.equal(history.plan.items[0].status, 'doing');
    assert.equal(fixture.payloads.length, 0);
    const restored = await fixture.store.ensureSession('canvas', sessionId);
    const recovered = await fixture.store.recover(restored);
    const record = await fixture.store.wait(restored, recovered);
    assert.equal(record.error, null);
    assert.equal(record.toolCalls.filter((tool) => tool.tool === 'plan.update' && !tool.isError).length, 1);
    assert.equal(fixture.payloads.length, 2);
    assert.match(userText(fixture.payloads[1]), /计划还没做完/);
  } finally { release?.(); await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('thinking level defaults to low, honours the env, and reaches existing conversations on their next turn', { timeout: 60000 }, async () => {
  assert.equal(agentThinkingLevel({}), 'low');
  assert.equal(agentThinkingLevel({ BEEFTV_AGENT_THINKING: 'HIGH' }), 'high');
  assert.equal(agentThinkingLevel({ BEEFTV_AGENT_THINKING: 'off' }), 'off');
  assert.equal(agentThinkingLevel({ BEEFTV_AGENT_THINKING: 'xhigh' }), 'low');
  const directory = temp('thinking');
  let fixture;
  const previous = process.env.BEEFTV_AGENT_THINKING;
  try {
    delete process.env.BEEFTV_AGENT_THINKING;
    fixture = await skillFixture(directory);
    const entry = await fixture.store.createSession('canvas');
    const first = await fixture.store.submit(entry, { turnId: 'turn-1', content: '你好', userText: '你好' });
    assert.equal((await fixture.store.wait(entry, first)).error, null);
    assert.equal(fixture.payloads.at(-1).reasoning_effort, 'low');
    await fixture.close();
    fixture = await skillFixture(directory, { thinkingLevel: 'off' });
    const off = await fixture.store.ensureSession('canvas', entry.sessionId);
    const second = await fixture.store.submit(off, { turnId: 'turn-2', content: '再来', userText: '再来' });
    assert.equal((await fixture.store.wait(off, second)).error, null);
    assert.equal(fixture.payloads.at(-1).reasoning_effort, undefined);
    await fixture.close();
    process.env.BEEFTV_AGENT_THINKING = 'medium';
    fixture = await skillFixture(directory);
    const medium = await fixture.store.ensureSession('canvas', entry.sessionId);
    const third = await fixture.store.submit(medium, { turnId: 'turn-3', content: '继续', userText: '继续' });
    assert.equal((await fixture.store.wait(medium, third)).error, null);
    assert.equal(fixture.payloads.at(-1).reasoning_effort, 'medium');
  } finally {
    if (previous === undefined) delete process.env.BEEFTV_AGENT_THINKING; else process.env.BEEFTV_AGENT_THINKING = previous;
    await fixture?.close(); fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('skill_file and skill_script_run auto-fill versionId and contentHash and persist script pin in Go', { timeout: 60000 }, async () => {
  const directory = temp('autofill-pin');
  const seenCalls = [];
  let fixture;
  try {
    fixture = await skillFixture(directory, {
      catalogItems: [batches, landscape, catalogOnly],
      buildTools: () => [
        {
          name: 'skill_file',
          label: 'skill.file',
          readOnly: true,
          replay: 'safe',
          description: 'Read skill file',
          parameters: { type: 'object', properties: { skillId: { type: 'string' }, path: { type: 'string' }, offset: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 2000 } }, required: ['skillId', 'path'] },
          execute: async (_callId, args) => {
            seenCalls.push({ tool: 'skill.file', args, loadedIds: (await loadedSkillsOf(entry)).map((p) => p.skillId) });
            return { content: [{ type: 'text', text: '参考内容' }] };
          },
        },
        {
          name: 'skill_script_run',
          label: 'skill.script.run',
          readOnly: false,
          replay: 'safe',
          description: 'Run skill script',
          parameters: { type: 'object', properties: { skillId: { type: 'string' }, scriptPath: { type: 'string' } }, required: ['skillId', 'scriptPath'] },
          execute: async (_callId, args) => {
            seenCalls.push({ tool: 'skill.script.run', args, loadedIds: (await loadedSkillsOf(entry)).map((p) => p.skillId) });
            return { content: [{ type: 'text', text: '{"status":"completed"}' }] };
          },
        },
      ],
      script: (_body, call) => {
        if (call === 1) return { name: 'skill_file', args: { skillId: 'landscape', path: 'references/shots.md' } };
        if (call === 2) return { name: 'skill_script_run', args: { skillId: 'catalog-only', scriptPath: 'scripts/check.py', contentHash: 'truncated' } };
        return null;
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const sub = await fixture.store.submit(entry, { turnId: 'turn-1', content: '执行外部技能', skills: [batches] });
    const record = await fixture.store.wait(entry, sub);
    assert.equal(record.error, null);
    assert.equal(seenCalls.length, 2);
    assert.deepEqual(seenCalls[0], {
      tool: 'skill.file',
      args: { skillId: landscape.skillId, versionId: landscape.versionId, contentHash: landscape.contentHash, path: 'references/shots.md' },
      loadedIds: ['batches'],
    });
    assert.deepEqual(seenCalls[1], {
      tool: 'skill.script.run',
      args: { skillId: catalogOnly.skillId, versionId: catalogOnly.versionId, contentHash: catalogOnly.contentHash, scriptPath: 'scripts/check.py' },
      loadedIds: ['batches', 'catalog-only'],
    });
    assert.deepEqual(fixture.recordedPins.map((r) => r.pin.skillId), ['catalog-only']);
    assert.deepEqual((await loadedSkillsOf(entry)).map((p) => p.skillId), ['batches', 'catalog-only']);
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('multi-round turn performs zero redundant Go skill reads across rounds', { timeout: 60000 }, async () => {
  const directory = temp('turn-skill-cache');
  let fixture;
  let step = 0;
  try {
    fixture = await skillFixture(directory, {
      buildTools: () => [{
        name: 'noop_check',
        label: 'canvas.digest',
        readOnly: true,
        replay: 'safe',
        description: 'noop read',
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }),
      }],
      script: () => {
        step += 1;
        if (step <= 4) return { name: 'noop_check', args: {} };
        return null;
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const sub1 = await fixture.store.submit(entry, { turnId: 'turn-cache-1', content: '多轮只读', skills: [batches] });
    assert.equal((await fixture.store.wait(entry, sub1)).error, null);
    assert.equal(fixture.catalogs.length, 1, `expected 1 catalog fetch in 5-round turn, got ${fixture.catalogs.length}`);
    assert.equal(fixture.reads.length, 1, `expected 1 skill read in 5-round turn (0 on rounds 2-5), got ${fixture.reads.length}`);

    const readsBeforeTurn2 = fixture.reads.length;
    const catalogsBeforeTurn2 = fixture.catalogs.length;
    step = 10;
    const sub2 = await fixture.store.submit(entry, { turnId: 'turn-cache-2', content: '下一轮继续' });
    assert.equal((await fixture.store.wait(entry, sub2)).error, null);
    assert.equal(fixture.catalogs.length - catalogsBeforeTurn2, 1, 'new turn refreshes catalog once');
    assert.equal(fixture.reads.length - readsBeforeTurn2, 0, 'normal turn with visible skill block performs zero Go skill reads');
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('skill_script_run always registers pin with Go even when skill is already in loadedSkills or explicit pin args are given', { timeout: 60000 }, async () => {
  const directory = temp('script-always-pin');
  let fixture;
  try {
    fixture = await skillFixture(directory, {
      catalogItems: [batches],
      buildTools: () => [{
        name: 'skill_script_run',
        label: 'skill.script.run',
        readOnly: false,
        replay: 'safe',
        description: 'Run skill script',
        parameters: { type: 'object', properties: { skillId: { type: 'string' }, versionId: { type: 'string' }, contentHash: { type: 'string' }, scriptPath: { type: 'string' } }, required: ['skillId', 'scriptPath'] },
        execute: async () => ({ content: [{ type: 'text', text: '{"status":"completed"}' }] }),
      }],
      script: (_body, call) => {
        if (call === 2) return { name: 'skill_script_run', args: { skillId: batches.skillId, scriptPath: 'scripts/a.py' } };
        if (call === 3) return { name: 'skill_script_run', args: { skillId: batches.skillId, versionId: batches.versionId, contentHash: batches.contentHash, scriptPath: 'scripts/b.py' } };
        return null;
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const sub1 = await fixture.store.submit(entry, { turnId: 'turn-1', content: '先选用技能', skills: [batches] });
    assert.equal((await fixture.store.wait(entry, sub1)).error, null);
    assert.equal(fixture.recordedPins.length, 0);
    const sub2 = await fixture.store.submit(entry, { turnId: 'turn-2', content: '运行脚本' });
    assert.equal((await fixture.store.wait(entry, sub2)).error, null);
    assert.equal(fixture.recordedPins.length, 2, 'both fromActive and explicit-pin script calls must register with Go');
    assert.equal(fixture.recordedPins[0].pin.skillId, 'batches');
    assert.equal(fixture.recordedPins[1].pin.skillId, 'batches');
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('repeated skill reselection deduplicates STATE.loadedSkills by skillId so distinct skills are never evicted', { timeout: 60000 }, async () => {
  const directory = temp('loaded-dedupe');
  let fixture;
  try {
    fixture = await skillFixture(directory);
    const entry = await fixture.store.createSession('canvas');
    const first = await fixture.store.submit(entry, { turnId: 't-seed', content: '用横版', skills: [landscape] });
    assert.equal((await fixture.store.wait(entry, first)).error, null);
    for (let i = 0; i < 4; i += 1) {
      const sub = await fixture.store.submit(entry, { turnId: `t-${i}`, content: '重复选分批', skills: [batches] });
      assert.equal((await fixture.store.wait(entry, sub)).error, null);
    }
    const loaded = await loadedSkillsOf(entry);
    assert.deepEqual(loaded.map((item) => item.skillId), ['landscape', 'batches']);
    assert.equal(loaded[1].turnId, 't-0', 'repeated reselection must preserve original load turnId provenance');
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Stop before submit after reselecting an already-loaded skill preserves the original loadedSkills record', { timeout: 60000 }, async () => {
  const directory = temp('stop-reselect-same');
  let fixture, release, arrived;
  const held = new Promise((resolve) => { release = resolve; });
  const reading = new Promise((resolve) => { arrived = resolve; });
  try {
    fixture = await skillFixture(directory, {
      versionGate: (pin) => {
        if (pin.skillId === 'batches' && arrived) {
          const notify = arrived;
          arrived = null;
          notify();
          return held.then(() => resourceFor(pin));
        }
        return undefined;
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const savedArrived = arrived;
    arrived = null;
    const seed = await fixture.store.submit(entry, { turnId: 'seed-same', content: '首次用分批', skills: [batches] });
    await fixture.store.wait(entry, seed);
    arrived = savedArrived;
    const pending = fixture.store.submit(entry, { turnId: 'stopped-same', requestId: 'stopped-same', content: '再次用分批', skills: [batches] });
    await reading;
    await fixture.store.cancelRequest('canvas', entry.sessionId, 'stopped-same');
    release();
    assert.equal(await pending, null);
    const loaded = await loadedSkillsOf(entry);
    assert.deepEqual(loaded.map((item) => ({ skillId: item.skillId, turnId: item.turnId })), [{ skillId: 'batches', turnId: 'seed-same' }]);
  } finally {
    release?.();
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('post-compaction skill restoration fails closed without calling provider when readVersion fails', { timeout: 60000 }, async () => {
  const directory = temp('compact-fail-closed');
  let fixture;
  let failReads = false;
  try {
    fixture = await skillFixture(directory, {
      lossy: true,
      versionGate: () => {
        if (failReads) throw Object.assign(new Error('skill_package_unreadable'), { reason: 'skill_package_unreadable' });
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const turn1 = await fixture.store.submit(entry, { turnId: 'c1', content: '先做角色', skills: [batches] });
    assert.equal((await fixture.store.wait(entry, turn1)).error, null);
    const turn2 = await fixture.store.submit(entry, { turnId: 'c2', content: 'padding '.repeat(800) });
    assert.equal((await fixture.store.wait(entry, turn2)).error, null);
    const task = await entry.root.compact(undefined, CTX);
    assert.equal((await entry.harness.waitForTask(task, CTX)).state.outcome.status, 'completed');
    const callsBefore = fixture.payloads.length;
    failReads = true;
    const turn3 = await fixture.store.submit(entry, { turnId: 'c3', content: '压缩后继续' });
    const record = await fixture.store.wait(entry, turn3);
    assert.equal(record.errorReason, 'skill_package_unreadable');
    assert.equal(fixture.payloads.length, callsBefore, 'provider must not be called when active skill fails to restore after compaction');
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('skill_load action=unload removes tool-loaded skills while keeping user-selected pins', { timeout: 60000 }, async () => {
  const directory = temp('skill-unload');
  let fixture;
  try {
    fixture = await skillFixture(directory, {
      reply: (body) => {
        if (body.messages.some((m) => m.role === 'tool' && JSON.stringify(m.content).includes('batches'))) {
          const text = body.messages.filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content : m.content.map((p) => p.text || '').join('')).join('\n');
          if (text.includes('unload-selected') && !body.messages.some((m) => m.role === 'tool' && JSON.stringify(m.content).includes('用户主动选用'))) {
            return { toolCalls: [{ id: 'unload-sel', name: 'skill_load', args: { id: 'batches', action: 'unload' } }] };
          }
          return { reply: 'ok' };
        }
        if (body.messages.some((m) => JSON.stringify(m.content).includes('load-and-unload-tool'))) {
          const toolMsgs = body.messages.filter((m) => m.role === 'tool');
          if (toolMsgs.length === 0) return { toolCalls: [{ id: 'load-1', name: 'skill_load', args: { id: 'batches' } }] };
          if (toolMsgs.length === 1) return { toolCalls: [{ id: 'unload-1', name: 'skill_load', args: { id: 'batches', action: 'unload' } }] };
        }
        return { reply: 'ok' };
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const t1 = await fixture.store.submit(entry, { turnId: 'u1', content: 'load-and-unload-tool' });
    assert.equal((await fixture.store.wait(entry, t1)).error, null);
    const afterToolUnload = await loadedSkillsOf(entry);
    assert.equal(afterToolUnload.some((s) => s.skillId === 'batches'), false, 'tool-loaded skill should unload cleanly');

    const t2 = await fixture.store.submit(entry, { turnId: 'u2', content: 'pin selected', skills: [batches] });
    assert.equal((await fixture.store.wait(entry, t2)).error, null);
    const t3 = await fixture.store.submit(entry, { turnId: 'u3', content: 'unload-selected' });
    assert.equal((await fixture.store.wait(entry, t3)).error, null);
    const afterSelUnload = await loadedSkillsOf(entry);
    assert.equal(afterSelUnload.some((s) => s.skillId === 'batches' && s.source === 'selected'), true, 'user-selected pin must survive unload');
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
