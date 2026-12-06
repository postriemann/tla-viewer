import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runCheck, runExample, exampleConfig, ENGINE, RUN_ENDS } from '../src/check.js';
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

test('checks a spec against a named model', async () => {
  const { output } = await runCheck(example('DieHard.tla'), { config: example('DieHard_typeok.cfg') });
  const result = parseTlcOutput(output);
  assert.equal(result.completed, true);
  assert.equal(result.distinct, 16);
});

test('makes an example run that a seed repeats', async () => {
  const run = await runExample(example('DieHard.tla'), { config: example('DieHard.cfg'), length: 12, seed: 7 });
  const result = parseTlcOutput(run.output);
  assert.equal(result.error.name, RUN_ENDS);
  assert.ok(result.trace.length >= 2, `a run of ${result.trace.length} states`);
  assert.deepEqual(result.trace[0].action, { name: null, args: null, initial: true, line: 15, endLine: 16, module: 'DieHard' });
  const again = await runExample(example('DieHard.tla'), { config: example('DieHard.cfg'), length: 12, seed: 7 });
  assert.deepEqual(parseTlcOutput(again.output).trace, result.trace);
});

test('an example run sets aside what the model checks', () => {
  assert.equal(
    exampleConfig('SPECIFICATION Spec\nCONSTANT N = 3\nINVARIANTS\n  TypeOK\nPROPERTY Live\nCHECK_DEADLOCK FALSE\nCONSTRAINT Small'),
    `SPECIFICATION Spec\nCONSTANT N = 3\nCONSTRAINT Small\nINVARIANT ${RUN_ENDS}\nCHECK_DEADLOCK TRUE\n`,
  );
});

test('stops when the check is cancelled', async () => {
  const controller = new AbortController();
  const running = runCheck(example('TwoPhase.tla'), { signal: controller.signal });
  controller.abort();
  await assert.rejects(running, { name: 'AbortError' });
});
