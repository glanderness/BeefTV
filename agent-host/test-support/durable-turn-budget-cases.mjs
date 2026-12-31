import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDurableTurnBudget } from '../durable-turn-budget.mjs';
import { spendModelRequest, spendToolStep } from '../request-budget.mjs';
test('turn request and tool budgets survive reopen and cannot reset by switching identity', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-turn-budget-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entry = { sessionId: 'durable:test', turn: { turnId: 'turn' }, generation: {}, budgetDirectory: directory };
  let budget = createDurableTurnBudget(entry, { maxRequests: 1, maxToolSteps: 1 });
  assert(spendModelRequest(budget).allowed); assert(spendToolStep(budget).allowed);
  budget = createDurableTurnBudget(entry, { maxRequests: 1, maxToolSteps: 1 });
  assert.equal(spendModelRequest(budget).allowed, false); assert.equal(spendToolStep(budget).allowed, false);
  budget.failure = { reason: 'turn_request_budget_exhausted', message: 'limit' };
  assert.equal(createDurableTurnBudget(entry).failure.reason, 'turn_request_budget_exhausted');
  assert.throws(() => createDurableTurnBudget({ ...entry, sessionId: 'foreign' }), /durable_budget_corrupt/);
  fs.writeFileSync(path.join(directory, fs.readdirSync(directory)[0]), '{broken');
  assert.throws(() => createDurableTurnBudget(entry), /durable_budget_corrupt/);
});

test('unlimited turn budgets count in memory without creating budgetDirectory or writing files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-turn-budget-lazy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'nested.budget');
  const entry = { sessionId: 'durable:lazy', turn: { turnId: 'turn-lazy' }, generation: {}, budgetDirectory: directory };
  const budget = createDurableTurnBudget(entry, { maxRequests: 0, maxToolSteps: 0 });
  assert(spendModelRequest(budget).allowed);
  assert(spendToolStep(budget).allowed);
  assert.equal(budget.requests, 1);
  assert.equal(budget.toolSteps, 1);
  assert.equal(fs.existsSync(directory), false);
});

test('non-persistent budgets (PG mode) perform zero disk IO even with limits and failures', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-turn-budget-mem-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'never-created.budget');
  const entry = { sessionId: 'durable:pg', turn: { turnId: 'turn-pg' }, generation: {}, budgetDirectory: directory };
  const budget = createDurableTurnBudget(entry, { maxRequests: 1, maxToolSteps: 1, persist: false });
  assert(spendModelRequest(budget).allowed);
  assert.equal(spendModelRequest(budget).allowed, false);
  assert(spendToolStep(budget).allowed);
  budget.failure = { reason: 'turn_request_budget_exhausted', message: 'limit' };
  assert.equal(budget.failure.reason, 'turn_request_budget_exhausted');
  assert.equal(fs.existsSync(directory), false);
  assert.deepEqual(fs.readdirSync(root), []);
});
