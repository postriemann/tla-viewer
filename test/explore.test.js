import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explore, withoutInvariants, jsonToTla, jsonDiff } from '../src/explore.js';

const example = name => readFileSync(new URL(`../examples/specs/${name}`, import.meta.url), 'utf8');
const twoPhase = {
  root: 'TwoPhase', modules: { TwoPhase: example('TwoPhase.tla') }, config: example('TwoPhase.cfg'),
  vars: ['rmState', 'tmState', 'tmPrepared', 'msgs'], modelValues: ['r1', 'r2', 'r3'],
};
const take = (r, label) => {
  const n = r.next.find(n => n.label === label);
  assert.ok(n, `${label} should be possible; got ${r.next.map(n => n.label).join(', ')}`);
  return { action: n.action, label: n.label, state: n.state };
};

test('starts from the initial state and lists what can happen next', () => {
  const start = explore({ ...twoPhase, path: [] });
  assert.equal(start.next.length, 1);
  const path = [{ action: null, label: null, state: start.next[0].state }];
  const r = explore({ ...twoPhase, path });
  assert.deepEqual(r.steps[0].vars, {
    msgs: '{}', rmState: '(r1 :> "working" @@ r2 :> "working" @@ r3 :> "working")', tmState: '"init"', tmPrepared: '{}',
  });
  assert.deepEqual(r.next.map(n => n.label), [
    'TMAbort', 'RMPrepare(r1)', 'RMChooseToAbort(r1)', 'RMPrepare(r2)', 'RMChooseToAbort(r2)', 'RMPrepare(r3)', 'RMChooseToAbort(r3)',
  ]);
  assert.deepEqual(r.next[1].changes, [
    { path: 'rmState[r1]', from: '"working"', to: '"prepared"' },
    { path: 'msgs', added: ['[type |-> "Prepared", rm |-> r1]'], removed: [] },
  ]);
  assert.equal(r.violation, null);
});

test('follows a path to the state where an invariant breaks', () => {
  let r = explore({ ...twoPhase, path: [] });
  const path = [{ action: null, label: null, state: r.next[0].state }];
  for (const label of ['RMPrepare(r1)', 'TMRcvPrepared(r1)', 'RMChooseToAbort(r1)', 'RMPrepare(r2)', 'TMRcvPrepared(r2)',
    'RMPrepare(r3)', 'TMRcvPrepared(r3)', 'TMCommit', 'RMRcvCommitMsg(r2)']) {
    r = explore({ ...twoPhase, path });
    path.push(take(r, label));
  }
  r = explore({ ...twoPhase, path });
  assert.equal(r.steps.length, 10);
  assert.equal(r.steps[9].label, 'RMRcvCommitMsg(r2)');
  assert.deepEqual(r.steps[9].changes, [{ path: 'rmState[r2]', from: '"prepared"', to: '"committed"' }]);
  assert.deepEqual(r.violation, { name: 'TCConsistent', step: 10 });
  // The broken invariant doesn't stop the exploring.
  assert.ok(r.next.some(n => n.label === 'RMRcvCommitMsg(r1)'));
});

test('says when a path no longer fits the spec', () => {
  const r = explore({ ...twoPhase, path: [{ action: null, state: { rmState: {}, tmState: 'nope', tmPrepared: [], msgs: [] } }] });
  assert.equal(r.stale, true);
  assert.match(r.error, /no longer allows this path/);
});

test('drops invariants from a config, and nothing else', () => {
  assert.equal(
    withoutInvariants('SPECIFICATION Spec\nCONSTANT N = 3\nINVARIANTS\n  TypeOK\n  Safe\nPROPERTY Live\nINVARIANT Other\n'),
    'SPECIFICATION Spec\nCONSTANT N = 3\nPROPERTY Live\n',
  );
});

test('shows everystate JSON values in TLA+ notation', () => {
  const show = v => jsonToTla(v, new Set(['r1']));
  assert.equal(show({ type: 'Prepared', rm: 'r1', ok: true, n: 2 }), '[type |-> "Prepared", rm |-> r1, ok |-> TRUE, n |-> 2]');
  assert.deepEqual(jsonDiff({ f: { a: 1, b: 2 }, s: [1] }, { f: { a: 1, b: 3 }, s: [1, 2] }, show), [
    { path: 'f[b]', from: '2', to: '3' },
    { path: 's', added: ['2'], removed: [] },
  ]);
});
