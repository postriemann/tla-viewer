import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runCheck, ENGINE } from '../src/check.js';
import { parseTlcOutput } from '../src/tlc.js';

const example = name => fileURLToPath(new URL(`../examples/specs/${name}`, import.meta.url));

test('checks a spec with everystate and reports in TLC format', async () => {
  const { output, exitCode } = await runCheck(example('DieHard.tla'));
  assert.equal(exitCode, 12);
  const result = parseTlcOutput(output);
  assert.equal(result.engine, ENGINE);
  assert.deepEqual(result.error, { kind: 'invariant', name: 'NotSolved' });
  // The well-known 6-step solution: the last state has 4 gallons in the big jug.
  assert.equal(result.trace.length, 7);
  assert.deepEqual(result.trace.at(-1).changes, [{ path: 'big', from: '5', to: '4' }, { path: 'small', from: '2', to: '3' }]);
});

test('finds the same counterexample as the saved output for TwoPhase', async () => {
  const { output } = await runCheck(example('TwoPhase.tla'));
  const result = parseTlcOutput(output);
  assert.deepEqual(result.error, { kind: 'invariant', name: 'TCConsistent' });
  assert.deepEqual([result.distinct, result.generated, result.trace.length], [436, 2074, 10]);
});

test('stops when the check is cancelled', async () => {
  const controller = new AbortController();
  const running = runCheck(example('TwoPhase.tla'), { signal: controller.signal });
  controller.abort();
  await assert.rejects(running, { name: 'AbortError' });
});
