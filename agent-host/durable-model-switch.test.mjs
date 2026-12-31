import { test, expect } from 'bun:test';
import { runDurableNodeCases } from './test-support/durable-node-test-runner.mjs';

test('official model switch and frozen SIGKILL recovery', async () => {
  expect(await runDurableNodeCases('./durable-model-switch-cases.mjs')).toContain('fail 0');
}, 70000);
