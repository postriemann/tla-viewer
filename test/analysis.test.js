import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSpec } from '../src/spec.js';
import { parseCfg } from '../src/cfg.js';
import { parseValue, show, diff } from '../src/tlc.js';

const example = name => readFileSync(new URL(`../examples/specs/${name}`, import.meta.url), 'utf8');

const twoPhase = buildSpec({
  id: 'TwoPhase.tla',
  source: example('TwoPhase.tla'),
  cfgSource: example('TwoPhase.cfg'),
  outputSource: example('TwoPhase.out'),
});
const dieHard = buildSpec({ id: 'DieHard.tla', source: example('DieHard.tla'), cfgSource: example('DieHard.cfg') });

test('reads the module comment, constants and variables', () => {
  assert.equal(twoPhase.module, 'TwoPhase');
  assert.match(twoPhase.doc, /^The two-phase commit protocol\./);
  assert.deepEqual(twoPhase.constants.map(c => [c.name, c.value]), [['RM', '{r1, r2, r3}']]);
  assert.deepEqual(twoPhase.variables.map(v => v.name), ['rmState', 'tmState', 'tmPrepared', 'msgs']);
  const rmState = twoPhase.variables[0];
  assert.equal(rmState.doc, 'rmState[rm] is the state of resource manager rm.');
  assert.equal(rmState.type, 'rmState \\in [RM -> {"working", "prepared", "committed", "aborted"}]');
  assert.equal(rmState.init, 'rmState = [rm \\in RM |-> "working"]');
});

test('reads the spec formula', () => {
  assert.deepEqual(twoPhase.spec, { name: 'TPSpec', init: 'TPInit', next: 'TPNext', vars: 'vars', fairness: ['WF_vars(TPNext)'] });
  assert.equal(dieHard.spec.vars, '<<big, small>>');
});

test('breaks the next-state relation into actions', () => {
  assert.deepEqual(twoPhase.actions.map(a => a.name), [
    'TMCommit', 'TMAbort', 'TMRcvPrepared', 'RMPrepare', 'RMChooseToAbort', 'RMRcvCommitMsg', 'RMRcvAbortMsg',
  ]);
  const prepare = twoPhase.actions.find(a => a.name === 'RMPrepare');
  assert.deepEqual(prepare.context, ['\\E rm \\in RM']);
  assert.deepEqual(prepare.guards.map(g => g.text), ['rmState[rm] = "working"']);
  assert.deepEqual(prepare.writes, ['rmState', 'msgs']);
  assert.deepEqual(prepare.unchanged, ['tmState', 'tmPrepared']);
});

test("treats x' = x as leaving x unchanged", () => {
  const fill = dieHard.actions.find(a => a.name === 'FillSmall');
  assert.deepEqual(fill.writes, ['small']);
  assert.deepEqual(fill.unchanged, ['big']);
  assert.equal(fill.doc, 'Fill a jug from the faucet.');
});

test('works out how enum-valued variables move', () => {
  const rm = twoPhase.lifecycles.find(l => l.variable === 'rmState');
  assert.equal(rm.initial, 'working');
  assert.deepEqual(rm.transitions.map(t => `${t.from ?? '*'}->${t.to}:${t.actions}`), [
    'working->prepared:RMPrepare',
    'working->aborted:RMChooseToAbort',
    'prepared->aborted:RMChooseToAbort',
    '*->committed:RMRcvCommitMsg',
    '*->aborted:RMRcvAbortMsg',
  ]);
  assert.equal(dieHard.lifecycles.length, 0);
});

test('gives each property a status from the TLC output', () => {
  assert.deepEqual(twoPhase.properties.map(p => [p.name, p.kind, p.status]), [
    ['TPTypeOK', 'invariant', 'held'],
    ['TCConsistent', 'invariant', 'violated'],
    ['Termination', 'property', 'unchecked'],
  ]);
  assert.deepEqual(dieHard.properties.map(p => p.status), ['unchecked', 'unchecked']);
  assert.equal(dieHard.properties[1].doc, 'TLC finds a solution by showing that this invariant can be violated.');
});

test('reads the TLC result and trace', () => {
  assert.equal(twoPhase.result.status, 'error');
  assert.deepEqual(twoPhase.result.error, { kind: 'invariant', name: 'TCConsistent' });
  assert.equal(twoPhase.result.stats.distinct, 221);
  assert.equal(twoPhase.trace.length, 10);
  const last = twoPhase.trace[9];
  assert.deepEqual(last.action, { name: 'RMRcvCommitMsg', args: 'r1', line: 63, endLine: 65, module: 'TwoPhase' });
  assert.deepEqual(last.changes, [{ path: 'rmState[r1]', from: '"prepared"', to: '"committed"' }]);
  assert.equal(dieHard.result, null);
});

test('parses TLC values and diffs them', () => {
  const v = parseValue('(a :> {1, 2} @@ b :> [x |-> <<"s">>, y |-> TRUE])');
  assert.equal(show(v), '(a :> {1, 2} @@ b :> [x |-> <<"s">>, y |-> TRUE])');
  assert.deepEqual(diff({ s: parseValue('{1, 2}') }, { s: parseValue('{2, 3}') }), [{ path: 's', added: ['3'], removed: ['1'] }]);
  assert.deepEqual(diff({ r: parseValue('[x |-> 1, y |-> 2]') }, { r: parseValue('[x |-> 1, y |-> 3]') }), [{ path: 'r.y', from: '2', to: '3' }]);
});

test('parses model configs', () => {
  const cfg = parseCfg('SPECIFICATION Spec\nCONSTANTS\n  N = 3\n  Procs = {p1, p2}\nINVARIANTS TypeOK Safe\nPROPERTY Live\nCHECK_DEADLOCK FALSE\n');
  assert.equal(cfg.specification, 'Spec');
  assert.deepEqual(cfg.constants.map(c => [c.name, c.value]), [['N', '3'], ['Procs', '{p1, p2}']]);
  assert.deepEqual(cfg.invariants, ['TypeOK', 'Safe']);
  assert.deepEqual(cfg.properties, ['Live']);
  assert.equal(cfg.checkDeadlock, false);
});
