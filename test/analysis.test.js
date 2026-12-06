import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSpec } from '../src/spec.js';
import { parseCfg } from '../src/cfg.js';
import { parseTlcOutput, tlcFromJson, parseValue, show, diff } from '../src/tlc.js';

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

test('follows updates into IF branches and helper actions', () => {
  const door = buildSpec({ id: 'Door.tla', source: [
    '---- MODULE Door ----',
    'VARIABLES door, alarm, log',
    '',
    'TypeOK == /\\ door \\in {"open", "closed", "locked"}',
    '          /\\ alarm \\in {"off", "on"}',
    '          /\\ log \\in {"none", "entry"}',
    '',
    'Init == door = "closed" /\\ alarm = "off" /\\ log = "none"',
    '',
    'Sound(level) == IF level = "loud" THEN alarm\' = "on" ELSE UNCHANGED alarm',
    '',
    'Open == /\\ door = "closed"',
    "        /\\ door' = \"open\"",
    '        /\\ UNCHANGED <<alarm, log>>',
    '',
    'Close == /\\ door = "open"',
    "         /\\ IF alarm = \"on\" THEN door' = \"locked\" ELSE door' = \"closed\"",
    '         /\\ UNCHANGED <<alarm, log>>',
    '',
    'Force == /\\ door = "locked"',
    '         /\\ Sound("loud")',
    "         /\\ log' = IF alarm = \"on\" THEN \"entry\" ELSE log",
    '         /\\ UNCHANGED door',
    '',
    'Next == Open \\/ Close \\/ Force',
    'Spec == Init /\\ [][Next]_<<door, alarm, log>>',
    '====',
  ].join('\n') });
  const force = door.actions.find(a => a.name === 'Force');
  assert.deepEqual(force.guards.map(g => g.text), ['door = "locked"']);
  assert.deepEqual(force.writes, ['alarm', 'log']);
  assert.deepEqual(force.unchanged, ['door']);
  const moves = name => door.lifecycles.find(l => l.variable === name);
  assert.deepEqual(moves('door').transitions.map(t => `${t.from}->${t.to}`), ['open->closed', 'open->locked', 'closed->open']);
  assert.deepEqual(moves('alarm').transitions.map(t => `${t.from ?? '*'}->${t.to}:${t.actions}`), ['*->on:Force']);
  // log is set to "entry" or left as it was: the second isn't a value the viewer can name.
  assert.deepEqual(moves('log').transitions.map(t => `${t.from ?? '*'}->${t.to}`), ['*->entry']);
  assert.deepEqual(moves('log').unclear, ['Force']);
});

test('a /\\ list with a \\/ inside is one action, not a choice of actions', () => {
  const spec = buildSpec({ id: 'Retry.tla', source: [
    '---- MODULE Retry ----',
    'VARIABLES stage, failed',
    'Fail == failed\' = TRUE /\\ UNCHANGED stage',
    'Commit == /\\ stage = "commit"',
    '          /\\ \\/ Fail',
    "             \\/ /\\ stage' = \"done\"",
    '                /\\ UNCHANGED failed',
    "Next == Commit \\/ (stage' = stage /\\ UNCHANGED failed)",
    '====',
  ].join('\n') });
  const commit = spec.actions.find(a => a.name === 'Commit');
  assert.ok(commit, `actions: ${spec.actions.map(a => a.name ?? a.inline).join(', ')}`);
  assert.deepEqual(commit.guards.map(g => g.text), ['stage = "commit"']);
  assert.deepEqual(commit.writes.sort(), ['failed', 'stage']);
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
  assert.equal(twoPhase.result.stats.distinct, 436);
  assert.equal(twoPhase.result.stats.engine, 'everystate 0.4.6');
  assert.equal(twoPhase.trace.length, 10);
  const last = twoPhase.trace[9];
  assert.deepEqual(last.action, { name: 'RMRcvCommitMsg', args: 'r2', line: 63, endLine: 65, module: 'TwoPhase' });
  assert.deepEqual(last.changes, [{ path: 'rmState[r2]', from: '"prepared"', to: '"committed"' }]);
  assert.equal(dieHard.result, null);
});

test('keeps the details of errors that are not violations', () => {
  const syntax = parseTlcOutput([
    'TLC2 Version 2.19 of 08 August 2024 (everystate 0.4.6)',
    'Parsing file Broken.tla',
    "Expected expression but found '====' at line 5, col 1 of module Broken",
    'Error: Parsing or semantic analysis failed.',
    'Finished in 00s at (2026-12-06 16:26:33)',
  ].join('\n'));
  assert.deepEqual(syntax.error, {
    kind: 'other', name: null, message: 'Parsing or semantic analysis failed.',
    detail: "Expected expression but found '====' at line 5, col 1 of module Broken",
  });
  const config = parseTlcOutput('Error: TLC encountered the following error reading the configuration file Broken.cfg:\nFile not found.\nFinished in 00s');
  assert.equal(config.error.message, 'TLC encountered the following error reading the configuration file Broken.cfg: File not found.');
});

test("reads everystate's JSON results the same way as its TLC-format output", () => {
  const json = {
    status: 'invariant', name: 'NotSolved', generated: 73, distinct: 14, queue: 1, depth: 7,
    trace: [{ action: null, state: { big: '0', small: '0' } }, { action: 'FillBig', state: { big: '5', small: '0' } }],
  };
  const out = parseTlcOutput(tlcFromJson(json, 'everystate 0.4.6'));
  assert.equal(out.engine, 'everystate 0.4.6');
  assert.deepEqual(out.error, { kind: 'invariant', name: 'NotSolved' });
  assert.deepEqual([out.distinct, out.depth], [14, 7]);
  assert.deepEqual(out.trace.map(s => s.action), [{ name: null, initial: true }, { name: 'FillBig' }]);
  assert.deepEqual(out.trace[1].changes, [{ path: 'big', from: '0', to: '5' }]);
  const broken = parseTlcOutput(tlcFromJson({ status: 'setup-error', kind: 'parse', message: 'Expected expression' }));
  assert.deepEqual([broken.error.message, broken.error.detail], ['Parsing or semantic analysis failed.', 'Expected expression']);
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
