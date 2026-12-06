// Steps through a spec one action at a time, using everystate's `conform`. That checks a recorded run
// against the spec; when the last step of the run doesn't match, it lists every step the spec allows
// at that point. So to see what can happen next, we replay the path so far and end it with a state
// that matches nothing.

import { conform } from 'everystate';
import { parseValue, diff } from './tlc.js';

const PROBE = '\u0000tla-viewer: matches no state';
const SECTIONS = new Set([
  'SPECIFICATION', 'INIT', 'NEXT', 'INVARIANT', 'INVARIANTS', 'PROPERTY', 'PROPERTIES', 'CONSTANT', 'CONSTANTS',
  'CONSTRAINT', 'CONSTRAINTS', 'ACTION_CONSTRAINT', 'ACTION_CONSTRAINTS', 'SYMMETRY', 'VIEW', 'CHECK_DEADLOCK',
  'POSTCONDITION', 'ALIAS',
]);

// The config without its invariants: a broken invariant would otherwise stop the replay before it
// reaches the end of the path, and hide what can happen next.
export function withoutInvariants(cfg) {
  let skipping = false;
  return cfg.split('\n').filter(line => {
    if (!line.trim()) return true;
    const keyword = /^\s*([A-Z_]+)\b/.exec(line)?.[1];
    if (keyword && SECTIONS.has(keyword)) skipping = keyword === 'INVARIANT' || keyword === 'INVARIANTS';
    return !skipping;
  }).join('\n');
}

/**
 * `path` is the steps taken so far: [{ action, state }], where `state` is a state as everystate gives it
 * (JSON values) and `action` is null for the initial state. Returns the path's states in TLA+ text with
 * what each step changed, the steps that can happen next, and the first invariant the path breaks.
 */
export function explore({ root, modules, config, vars, path, modelValues = [] }) {
  const observations = path.map(s => (s.action ? { action: s.action, state: s.state } : { state: s.state }));
  const probe = { state: Object.fromEntries(vars.map(v => [v, PROBE])) };
  const r = conform({ root, modules, config: withoutInvariants(config), trace: [...observations, probe], behavior: true });
  if (r.status !== 'mismatch') return { error: r.message ?? `everystate answered "${r.status}"` };
  if (r.failed?.index !== path.length + 1) {
    return { error: 'The spec no longer allows this path, probably because it changed. Start again.', stale: true };
  }

  const values = (r.behavior ?? []).map(b => Object.fromEntries(Object.entries(b.state).map(([k, v]) => [k, parseValue(v)])));
  const steps = (r.behavior ?? []).map((b, i) => ({
    label: path[i]?.label ?? (i === 0 ? null : b.action),
    action: b.action,
    vars: b.state,
    changes: i === 0 ? [] : diff(values[i - 1], values[i]),
  }));

  const show = v => jsonToTla(v, new Set(modelValues));
  const current = path.at(-1)?.state;
  const next = path.length === 0
    ? (r.nearest ?? []).filter(n => n.action == null).map(n => {
      const state = Object.fromEntries(n.differs.map(d => [d.var, d.expected]));
      return { label: null, action: null, state, changes: Object.entries(state).map(([k, v]) => ({ path: k, to: show(v) })) };
    })
    : (r.enabled ?? []).map(e => ({ label: e.action, action: e.action.replace(/\(.*$/s, ''), state: e.produces, changes: jsonDiff(current, e.produces, show) }));

  let violation = null;
  if (path.length) {
    const v = conform({ root, modules, config, trace: observations });
    if (v.status === 'invariant') violation = { name: v.name, step: v.line };
  }
  return {
    steps,
    next,
    // everystate lists at most a few initial states, and may cut the list of next steps short.
    more: path.length === 0 ? next.length >= 3 : r.enabledMore ?? 0,
    violation,
  };
}

// The other way: a TLC value (as parseValue in tlc.js reads it) in everystate's JSON form, so a run
// from TLC's output, such as a counterexample, can be replayed.
export function tlaToJson(v) {
  switch (v.k) {
    case 'set': case 'seq': return v.items.map(tlaToJson);
    case 'rec': return Object.fromEntries(v.fields.map(([f, x]) => [f, tlaToJson(x)]));
    case 'fn': return Object.fromEntries(v.entries.map(([k, x]) => [k.k === 'atom' ? atom(k.v) : JSON.stringify(tlaToJson(k)), tlaToJson(x)]));
    default: return atom(v.v);
  }
}

function atom(t) {
  if (t.startsWith('"')) return JSON.parse(t);
  if (t === 'TRUE' || t === 'FALSE') return t === 'TRUE';
  return /^-?\d+$/.test(t) ? Number(t) : t;
}

// everystate gives the states it lists as JSON. Show them in TLA+ notation: records and functions as
// records, sets as sets. Model values (from the config) are bare names; other strings are quoted.
export function jsonToTla(v, modelValues = new Set()) {
  if (typeof v === 'string') return modelValues.has(v) ? v : JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (Array.isArray(v)) return `{${v.map(x => jsonToTla(x, modelValues)).join(', ')}}`;
  if (v && typeof v === 'object') return `[${Object.entries(v).map(([k, x]) => `${k} |-> ${jsonToTla(x, modelValues)}`).join(', ')}]`;
  return String(v);
}

// The same shape of changes as diff() in tlc.js, for states in everystate's JSON form.
export function jsonDiff(before, after, show) {
  const changes = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const [name, b] of Object.entries(after)) {
    const a = before?.[name];
    if (same(a, b)) continue;
    if (Array.isArray(a) && Array.isArray(b)) {
      const has = (list, x) => list.some(y => same(x, y));
      changes.push({ path: name, added: b.filter(x => !has(a, x)).map(show), removed: a.filter(x => !has(b, x)).map(show) });
    } else if (a && b && typeof a === 'object' && typeof b === 'object' && same(Object.keys(a).sort(), Object.keys(b).sort())) {
      for (const k of Object.keys(b)) if (!same(a[k], b[k])) changes.push({ path: `${name}[${k}]`, from: show(a[k]), to: show(b[k]) });
    } else {
      changes.push({ path: name, ...(a === undefined ? {} : { from: show(a) }), to: show(b) });
    }
  }
  return changes;
}
