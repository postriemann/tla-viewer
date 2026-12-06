// Reads a TLA+ module into the structure the viewer shows: variables, actions, properties and so on.
// This is a lightweight reader, not SANY. It relies on the usual layout conventions (definitions start
// in column 1, bulleted /\ and \/ lists are aligned) and degrades to showing source when it can't tell.

import { lex, code } from '../public/lexer.js';

const UNIT_KEYWORDS = new Set([
  'CONSTANT', 'CONSTANTS', 'VARIABLE', 'VARIABLES', 'EXTENDS', 'ASSUME', 'ASSUMPTION', 'AXIOM', 'THEOREM',
  'LEMMA', 'PROPOSITION', 'COROLLARY', 'INSTANCE', 'LOCAL', 'RECURSIVE', 'USE', 'HIDE',
]);
const OPEN = new Set(['(', '[', '{', '<<']);
const CLOSE = new Set([')', ']', '}', '>>', ']_', '>>_']);
// Constructs whose body runs to the end of the expression, so splitting must stop at them.
const BINDERS = new Set(['\\E', '\\A', '\\EE', '\\AA', 'CHOOSE', 'LET', 'IF', 'CASE', 'LAMBDA']);
const TEMPORAL_OPS = new Set(['[]', '<>', '~>', '-+->', 'WF_', 'SF_']);
const LEVEL = { constant: 0, state: 1, action: 2, temporal: 3 };

const text = (src, toks) => toks.length ? src.slice(toks[0].pos, toks[toks.length - 1].pos + toks[toks.length - 1].t.length) : '';
const norm = toks => toks.map(t => t.t).join(' ');

function matching(toks, i) {
  let depth = 0;
  for (let j = i; j < toks.length; j++) {
    if (OPEN.has(toks[j].t)) depth++;
    else if (CLOSE.has(toks[j].t) && --depth === 0) return j;
  }
  return -1;
}

function stripParens(toks) {
  while (toks.length > 1 && toks[0].t === '(' && matching(toks, 0) === toks.length - 1) toks = toks.slice(1, -1);
  return toks;
}

// Splits a conjunction or disjunction into its parts, handling both bulleted lists and infix use.
export function splitJunction(toks, op) {
  toks = stripParens(toks);
  if (!toks.length) return [];
  // A bulleted list of the other kind is one whole: \/ inside a /\ list doesn't split the list.
  const other = op === '/\\' ? '\\/' : '/\\';
  if (toks[0].t === other) return [toks];
  const parts = [];
  let depth = 0, start = 0;
  if (toks[0].t === op) {
    const column = toks[0].col;
    start = 1;
    for (let j = 1; j < toks.length; j++) {
      const t = toks[j];
      if (OPEN.has(t.t)) depth++;
      else if (CLOSE.has(t.t)) depth--;
      else if (depth === 0 && t.t === op && t.col === column) { parts.push(toks.slice(start, j)); start = j + 1; }
    }
    parts.push(toks.slice(start));
    return parts.filter(p => p.length);
  }
  for (let j = 0; j < toks.length; j++) {
    const t = toks[j];
    if (OPEN.has(t.t)) depth++;
    else if (CLOSE.has(t.t)) depth--;
    else if (depth === 0 && BINDERS.has(t.t)) break;
    else if (depth === 0 && t.t === op && j > start) { parts.push(toks.slice(start, j)); start = j + 1; }
  }
  parts.push(toks.slice(start));
  return parts.filter(p => p.length);
}

// "\E x \in S : body" -> { bound: "x \in S", body }
function quantifier(src, toks) {
  toks = stripParens(toks);
  if (!toks.length || !['\\E', '\\A'].includes(toks[0].t)) return null;
  let depth = 0;
  for (let j = 1; j < toks.length; j++) {
    if (OPEN.has(toks[j].t)) depth++;
    else if (CLOSE.has(toks[j].t)) depth--;
    else if (depth === 0 && toks[j].t === ':') {
      return { op: toks[0].t, bound: text(src, toks.slice(1, j)), body: toks.slice(j + 1) };
    }
  }
  return null;
}

// "Name" or "Name(args)" spanning all of toks.
function asCall(src, toks) {
  toks = stripParens(toks);
  if (!toks.length || toks[0].k !== 'id') return null;
  if (toks.length === 1) return { name: toks[0].t, args: '' };
  if (toks[1].t === '(' && matching(toks, 1) === toks.length - 1) return { name: toks[0].t, args: text(src, toks.slice(2, -1)) };
  return null;
}

/* ---------- module structure ---------- */

function cleanComments(comments) {
  const lines = comments.flatMap(c => c.t.split('\n')).map(l => {
    l = l.trim().replace(/^\\\*+/, '').replace(/\*+\)$/, '').replace(/^\(\*+/, '').replace(/^\*+\s/, '').trim();
    return /^[*\-=~_ ()]*$/.test(l) ? '' : l;
  });
  const paragraphs = [];
  let current = [];
  for (const l of lines) {
    if (l) current.push(l);
    else if (current.length) { paragraphs.push(current.join(' ')); current = []; }
  }
  if (current.length) paragraphs.push(current.join(' '));
  return paragraphs.join('\n\n');
}

function isDefStart(toks, i) {
  const t = toks[i];
  if (t.col !== 1 || t.k !== 'id') return false;
  let j = i + 1;
  if (toks[j] && (toks[j].t === '(' || toks[j].t === '[')) j = matching(toks, j) + 1;
  if (j > 0 && toks[j] && toks[j].t === '==') return true;
  // Infix definitions such as "a \prec b == ..."
  return toks[i + 1]?.k === 'op' && toks[i + 2]?.k === 'id' && toks[i + 3]?.t === '==';
}

export function parseModule(src) {
  const all = lex(src);
  const toks = code(all);
  const comments = all.filter(t => t.k === 'com');
  const moduleAt = toks.findIndex(t => t.t === 'MODULE');
  const name = moduleAt >= 0 ? toks[moduleAt + 1]?.t : null;
  const headerLine = moduleAt >= 0 ? toks[moduleAt].line : 0;
  let end = toks.findIndex((t, i) => i > moduleAt && t.k === 'rule' && t.t[0] === '=');
  if (end < 0) end = toks.length;
  const body = toks.slice(0, end).filter(t => t.line > headerLine);

  const codeLines = new Set(toks.map(t => t.line));
  const commentByLine = new Map();
  for (const c of comments) {
    const last = c.line + c.t.split('\n').length - 1;
    for (let l = c.line; l <= last; l++) if (!commentByLine.has(l)) commentByLine.set(l, c);
  }

  // The module comment is the block of comments right under the MODULE line.
  const header = [];
  for (let l = headerLine + 1; commentByLine.has(l) && !codeLines.has(l); ) {
    const c = commentByLine.get(l);
    header.push(c);
    l = c.line + c.t.split('\n').length;
  }
  const headerSet = new Set(header);

  // Comments directly above a line, with no blank line in between.
  const docAbove = line => {
    const found = [];
    for (let l = line - 1; l > headerLine && commentByLine.has(l) && !codeLines.has(l); ) {
      const c = commentByLine.get(l);
      if (headerSet.has(c) || /--(fair\s+)?algorithm/.test(c.t)) break;
      found.unshift(c);
      l = c.line - 1;
    }
    return found;
  };

  const starts = [];
  body.forEach((t, i) => {
    if (t.col === 1 && (t.k === 'rule' || (t.k === 'kw' && UNIT_KEYWORDS.has(t.t)) || isDefStart(body, i))) starts.push(i);
  });

  const mod = { name, doc: cleanComments(header), extends: [], constants: [], variables: [], definitions: [], theorems: [], instances: [] };
  starts.forEach((s, n) => {
    const unit = body.slice(s, n + 1 < starts.length ? starts[n + 1] : body.length);
    const first = unit[0];
    if (first.k === 'rule') return;
    const endLine = unit[unit.length - 1].line;
    const trailing = comments.filter(c => c.line === first.line && c.pos > first.pos && c.t.startsWith('\\*'));
    const doc = cleanComments([...docAbove(first.line), ...trailing]);
    if (first.t === 'EXTENDS') {
      mod.extends = unit.filter(t => t.k === 'id').map(t => t.t);
    } else if (/^(CONSTANT|VARIABLE)S?$/.test(first.t)) {
      const list = first.t.startsWith('CONSTANT') ? mod.constants : mod.variables;
      const items = [];
      let depth = 0, current = [];
      for (const t of unit.slice(1)) {
        if (OPEN.has(t.t)) depth++;
        else if (CLOSE.has(t.t)) depth--;
        if (depth === 0 && t.t === ',') { items.push(current); current = []; } else current.push(t);
      }
      items.push(current);
      items.filter(it => it.length && it[0].k === 'id').forEach((it, k, arr) => {
        const nextLine = arr[k + 1] ? arr[k + 1][0].line : Infinity;
        const own = [];
        for (const c of comments) {
          if (c.line === it[0].line && c.pos > it[0].pos && c.line < nextLine) own.push(c);
        }
        // An indented comment block under the item also describes it.
        for (let l = it[it.length - 1].line + 1; l < nextLine && commentByLine.has(l) && !codeLines.has(l); ) {
          const c = commentByLine.get(l);
          if (c.col === 1) break;
          own.push(c);
          l = c.line + c.t.split('\n').length;
        }
        list.push({ name: it[0].t, line: it[0].line, doc: cleanComments(own) || (arr.length === 1 ? doc : '') });
      });
    } else if (['THEOREM', 'ASSUME', 'ASSUMPTION', 'AXIOM', 'LEMMA', 'PROPOSITION', 'COROLLARY'].includes(first.t)) {
      mod.theorems.push({ kind: first.t, line: first.line, text: text(src, unit), tokens: unit.slice(1) });
    } else if (first.t === 'INSTANCE' || (first.t === 'LOCAL' && unit[1]?.t === 'INSTANCE')) {
      mod.instances.push({ line: first.line, text: text(src, unit) });
    } else if (first.k === 'id' || first.t === 'LOCAL') {
      const head = first.t === 'LOCAL' ? unit.slice(1) : unit;
      const eq = head.findIndex(t => t.t === '==');
      if (eq < 0) return;
      const params = head[1]?.t === '(' ? text(src, head.slice(2, eq - 1)) : '';
      mod.definitions.push({
        name: head[0].t, params, line: first.line, endLine, doc,
        text: text(src, unit), body: head.slice(eq + 1),
      });
    }
  });
  return mod;
}

/* ---------- analysis ---------- */

export function analyze(src, cfg = null) {
  const mod = parseModule(src);
  const defs = new Map(mod.definitions.map(d => [d.name, d]));
  const vars = new Set(mod.variables.map(v => v.name));

  // Level of each definition: constant, state, action or temporal.
  const base = new Map(), refs = new Map();
  for (const d of mod.definitions) {
    let level = 0;
    for (const t of d.body) {
      if (TEMPORAL_OPS.has(t.t)) level = Math.max(level, 3);
      else if (t.k === 'prime' || t.t === 'UNCHANGED') level = Math.max(level, 2);
      else if (t.k === 'id' && vars.has(t.t)) level = Math.max(level, 1);
    }
    base.set(d.name, level);
    refs.set(d.name, [...new Set(d.body.filter(t => t.k === 'id' && defs.has(t.t) && t.t !== d.name).map(t => t.t))]);
  }
  const level = new Map(base);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, rs] of refs) {
      const l = Math.max(level.get(name), ...rs.map(r => level.get(r)));
      if (l !== level.get(name)) { level.set(name, l); changed = true; }
    }
  }
  const levelName = n => Object.keys(LEVEL).find(k => LEVEL[k] === level.get(n));

  // The specification formula: Init /\ [][Next]_vars /\ fairness.
  const specName = cfg?.specification
    || mod.definitions.find(d => d.name === 'Spec' && level.get(d.name) === 3)?.name
    || mod.definitions.find(d => level.get(d.name) === 3 && norm(d.body).includes('[] ['))?.name
    || null;
  const spec = { name: specName, init: cfg?.init || null, next: cfg?.next || null, vars: null, fairness: [] };
  if (specName && defs.has(specName)) {
    for (const part of splitJunction(defs.get(specName).body, '/\\')) {
      const p = stripParens(part);
      if (p[0]?.t === '[]' && p[1]?.t === '[') {
        const close = p.findIndex(t => t.t === ']_');
        const inner = asCall(src, p.slice(2, close));
        if (inner && !spec.next) spec.next = inner.name;
        if (close > 0) spec.vars = text(src, p.slice(close + 1));
      } else if (p[0]?.t === 'WF_' || p[0]?.t === 'SF_') {
        spec.fairness.push(text(src, p));
      } else {
        const call = asCall(src, p);
        if (call && !spec.init && level.get(call.name) <= 1) spec.init = call.name;
      }
    }
  }
  spec.init ||= defs.has('Init') ? 'Init' : null;
  spec.next ||= defs.has('Next') ? 'Next' : null;

  // Expand the next-state relation into its actions.
  const analyses = new Map();
  // The variables some tokens can set: primed directly, or by an action-level definition they use.
  const primedBy = new Map();
  const primedIn = toks => {
    const out = new Set();
    toks.forEach((t, j) => {
      if (t.k === 'prime') {
        const prev = toks[j - 1];
        if (prev?.k === 'id' && vars.has(prev.t)) out.add(prev.t);
        if (prev?.t === '>>') {
          let k = j - 1, depth = 0;
          for (; k >= 0; k--) { if (toks[k].t === '>>') depth++; else if (toks[k].t === '<<' && --depth === 0) break; }
          toks.slice(k, j).filter(u => u.k === 'id' && vars.has(u.t)).forEach(u => out.add(u.t));
        }
      } else if (t.k === 'id' && defs.has(t.t) && level.get(t.t) === 2) {
        if (!primedBy.has(t.t)) { primedBy.set(t.t, new Set()); primedBy.set(t.t, primedIn(defs.get(t.t).body)); }
        primedBy.get(t.t).forEach(v => out.add(v));
      }
    });
    return out;
  };
  // The bodies of the action-level definitions some tokens use, and of those they use in turn.
  const helperBodies = (toks, seen = new Set()) => {
    for (const t of toks) {
      if (t.k !== 'id' || seen.has(t.t) || !defs.has(t.t) || level.get(t.t) !== 2) continue;
      seen.add(t.t);
      helperBodies(defs.get(t.t).body, seen);
    }
    return [...seen].map(n => defs.get(n).body);
  };

  const analyzeAction = (name) => {
    if (analyses.has(name)) return analyses.get(name);
    const d = defs.get(name);
    // Each guard and effect records the line it starts on; keepLines are the lines that keep variables unchanged.
    const result = { binders: [], guards: [], effects: [], unchanged: [], keepLines: [], reads: [], writes: [] };
    analyses.set(name, result);
    let body = d.body, q;
    while ((q = quantifier(src, body)) && q.op === '\\E') { result.binders.push(q.bound); body = q.body; }
    for (const part of splitJunction(body, '/\\')) {
      const p = stripParens(part);
      const ids = p.filter(t => t.k === 'id' && vars.has(t.t)).map(t => t.t);
      const line = p[0]?.line;
      if (p[0]?.t === 'UNCHANGED') {
        result.unchanged.push(...expandTuple(p.slice(1)));
        result.keepLines.push(line);
        continue;
      }
      const call = asCall(src, p);
      // "x' = x" says x stays the same.
      if (p.length === 4 && p[1].k === 'prime' && p[2].t === '=' && p[0].t === p[3].t && vars.has(p[0].t)) {
        result.unchanged.push(p[0].t);
        result.keepLines.push(line);
        continue;
      }
      // Anything that primes a variable, says UNCHANGED, or uses another action (directly, in an IF
      // branch or under a quantifier) is an update; everything else is a condition.
      const updates = p.some(t => t.k === 'prime' || t.t === 'UNCHANGED' || (t.k === 'id' && defs.has(t.t) && level.get(t.t) === 2));
      if (updates) {
        result.effects.push({ text: text(src, part), writes: [...primedIn(p)], tokens: p, line });
        if (call && defs.has(call.name)) result.unchanged.push(...analyzeAction(call.name).unchanged);
      } else {
        result.guards.push({ text: text(src, part), reads: [...new Set(ids)], tokens: p, line });
      }
    }
    result.writes = [...new Set(result.effects.flatMap(e => e.writes))];
    result.reads = [...new Set(result.guards.flatMap(g => g.reads))];
    // A variable one branch keeps but another sets is changed, not kept.
    result.unchanged = [...new Set(result.unchanged)].filter(v => !result.writes.includes(v));
    return result;
  };
  function expandTuple(toks) {
    toks = stripParens(toks);
    const call = asCall(src, toks);
    if (call && vars.has(call.name)) return [call.name];
    if (call && defs.has(call.name)) return expandTuple(defs.get(call.name).body);
    return toks.filter(t => t.k === 'id' && vars.has(t.t)).map(t => t.t);
  }

  const actions = [];
  const seen = new Set();
  const walk = (toks, context) => {
    const q = quantifier(src, toks);
    if (q && q.op === '\\E') return walk(q.body, [...context, `\\E ${q.bound}`]);
    const parts = splitJunction(toks, '\\/');
    if (parts.length > 1) return parts.forEach(p => walk(p, context));
    const call = asCall(src, toks);
    if (call && defs.has(call.name) && !seen.has(call.name)) {
      const d = defs.get(call.name);
      let inner = d.body, iq;
      while ((iq = quantifier(src, inner)) && iq.op === '\\E') inner = iq.body;
      const innerCall = asCall(src, inner);
      const isGroup = splitJunction(inner, '\\/').length > 1 || (innerCall && defs.has(innerCall.name) && level.get(innerCall.name) === 2);
      if (isGroup) { seen.add(call.name); return walk(d.body, [...context, call.name]); }
      seen.add(call.name);
      const a = analyzeAction(call.name);
      actions.push({
        name: d.name, params: d.params, args: call.args, line: d.line, doc: d.doc, context,
        binders: a.binders, guards: a.guards.map(({ text, reads, line }) => ({ text, reads, line })),
        effects: a.effects.map(({ text, writes, line }) => ({ text, writes, line })),
        unchanged: a.unchanged, keepLines: a.keepLines, reads: a.reads, writes: a.writes,
      });
      return;
    }
    if (!call) actions.push({ name: null, inline: text(src, toks), context, line: toks[0]?.line });
  };
  if (spec.next && defs.has(spec.next)) walk(defs.get(spec.next).body, []);

  // Invariants and properties: from the config if there is one, otherwise from THEOREMs and names.
  const theoremClaims = [];
  for (const th of mod.theorems.filter(t => t.kind === 'THEOREM')) {
    const imp = th.tokens.findIndex(t => t.t === '=>');
    if (imp < 0) continue;
    const rhs = stripParens(th.tokens.slice(imp + 1));
    if (rhs[0]?.t === '[]') {
      for (const part of splitJunction(rhs.slice(1), '/\\')) {
        const call = asCall(src, part);
        if (call) theoremClaims.push(call.name);
      }
    }
  }
  const props = [];
  const addProp = (name, kind, from) => {
    if (props.some(p => p.name === name)) return;
    const d = defs.get(name);
    props.push({ name, kind, from, line: d?.line ?? null, doc: d?.doc ?? '', text: d?.text ?? name });
  };
  if (cfg) {
    cfg.invariants.forEach(n => addProp(n, 'invariant', 'config'));
    cfg.properties.forEach(n => addProp(n, 'property', 'config'));
  } else {
    theoremClaims.forEach(n => addProp(n, 'invariant', 'theorem'));
    mod.definitions
      .filter(d => level.get(d.name) === 1 && /(TypeOK|TypeInv|Inv|Invariant|Safe|Safety|Consistent)$/.test(d.name))
      .forEach(d => addProp(d.name, 'invariant', 'name'));
    mod.definitions
      .filter(d => level.get(d.name) === 3 && d.name !== spec.name && !d.body.some(t => t.t === ']_'))
      .forEach(d => addProp(d.name, 'property', 'name'));
  }

  // Types and initial values, read off the type invariant and Init.
  const typeDefs = [...props.filter(p => /type/i.test(p.name)).map(p => p.name), ...mod.definitions.filter(d => /^Type/.test(d.name)).map(d => d.name)];
  const variables = mod.variables.map(v => ({ ...v, type: null, init: null }));
  const byName = new Map(variables.map(v => [v.name, v]));
  for (const name of typeDefs) {
    for (const part of splitJunction(defs.get(name)?.body ?? [], '/\\')) {
      const v = byName.get(part[0]?.t);
      if (v && !v.type && ['\\in', '\\subseteq'].includes(part[1]?.t)) v.type = { text: text(src, part), tokens: part };
    }
  }
  if (spec.init && defs.has(spec.init)) {
    for (const part of splitJunction(defs.get(spec.init).body, '/\\')) {
      const v = byName.get(part[0]?.t);
      if (v && !v.init && ['=', '\\in'].includes(part[1]?.t)) v.init = { text: text(src, part), tokens: part };
    }
  }

  const constants = mod.constants.map(c => {
    const assigned = cfg?.constants.find(a => a.name === c.name);
    return { ...c, value: assigned ? assigned.value : null };
  });

  const roleOf = d => {
    if (d.name === spec.name) return 'spec';
    if (d.name === spec.init) return 'init';
    if (d.name === spec.next) return 'next';
    if (actions.some(a => a.name === d.name)) return 'action';
    const p = props.find(p => p.name === d.name);
    if (p) return p.kind;
    return levelName(d.name) === 'action' ? 'action' : 'definition';
  };

  return {
    module: mod.name,
    doc: mod.doc,
    extends: mod.extends,
    constants,
    variables: variables.map(v => ({ name: v.name, line: v.line, doc: v.doc, type: v.type?.text ?? null, init: v.init?.text ?? null })),
    spec,
    actions,
    properties: props,
    lifecycles: lifecycles(variables, actions.filter(a => a.name).map(a => {
      const analysis = analyzeAction(a.name);
      const tokens = analysis.effects.map(e => e.tokens);
      return { name: a.name, ...analysis, scan: [...tokens, ...helperBodies(tokens.flat())] };
    })),
    definitions: mod.definitions.map(d => ({ name: d.name, params: d.params, line: d.line, endLine: d.endLine, doc: d.doc, level: levelName(d.name), role: roleOf(d) })),
    theorems: mod.theorems.map(({ kind, line, text }) => ({ kind, line, text })),
  };
}

// For variables that take one of a few string values (an enum, or a function into one), work out how
// each action moves them between values: where from (its conditions), and where to (the values its
// updates give, in any IF branch and in the helpers it uses). An action that sets the variable in a
// way this can't read is listed in `unclear` rather than left out.
function lifecycles(variables, actions) {
  const out = [];
  const strings = s => [...s.matchAll(/"([^"]*)"/g)].map(m => m[1]);
  for (const v of variables) {
    if (!v.type) continue;
    const t = norm(v.type.tokens);
    const n = v.name;
    const fn = new RegExp(`^${n} \\\\in \\[ .+ -> \\{ ((?:"[^"]*" ,? ?)+)\\} \\]$`).exec(t);
    const en = new RegExp(`^${n} \\\\in \\{ ((?:"[^"]*" ,? ?)+)\\}$`).exec(t);
    if (!fn && !en) continue;
    const states = strings((fn || en)[1]);
    const subject = fn ? `${n} \\[ [^\\]]+ \\]` : n;
    let initial = null;
    if (v.init) {
      const i = norm(v.init.tokens);
      const m = fn ? new RegExp(`^${n} = \\[ .+ \\|-> "([^"]*)" \\]$`).exec(i) : new RegExp(`^${n} = "([^"]*)"$`).exec(i);
      if (m) initial = m[1];
    }
    const transitions = [], unclear = [];
    for (const a of actions) {
      if (!a.writes.includes(n)) continue;
      let from = null;
      for (const g of a.guards) {
        const s = norm(g.tokens);
        const eq = new RegExp(`^${subject} = "([^"]*)"$`).exec(s);
        const among = new RegExp(`^${subject} \\\\in \\{ ((?:"[^"]*" ,? ?)+)\\}$`).exec(s);
        if (eq) from = [eq[1]];
        else if (among) from = strings(among[1]);
      }
      const to = new Set();
      let readable = true;
      for (const toks of a.scan) {
        const found = assignedValues(toks, n, !!fn);
        found.values.forEach(x => to.add(x));
        readable &&= found.readable;
      }
      for (const x of to) transitions.push({ from, to: x, action: a.name });
      if (!readable || !to.size) unclear.push(a.name);
    }
    if (!transitions.length && !unclear.length) continue;
    const rows = new Map();
    for (const tr of transitions) {
      for (const f of tr.from || [null]) {
        if (f === tr.to) continue;
        const key = `${f}\u0000${tr.to}`;
        if (!rows.has(key)) rows.set(key, { from: f, to: tr.to, actions: [] });
        if (!rows.get(key).actions.includes(tr.action)) rows.get(key).actions.push(tr.action);
      }
    }
    const order = s => s === null ? states.length : states.indexOf(s);
    out.push({
      variable: n, perKey: !!fn, states, initial,
      transitions: [...rows.values()].sort((a, b) => order(a.from) - order(b.from) || order(a.to) - order(b.to)),
      unclear,
    });
  }
  return out;
}

// The string values `name' = …` gives in some tokens: `"x"`, each branch of `IF … THEN "x" ELSE "y"`,
// and, for a function, the new value in `[name EXCEPT ![k] = "x"]`. `readable` is false if some update
// gives a value that isn't one of those (such as another variable or an operator's argument).
function assignedValues(toks, name, fn) {
  const values = new Set();
  let readable = true;
  for (let j = 0; j + 2 < toks.length; j++) {
    if (!(toks[j].t === name && toks[j + 1].k === 'prime' && toks[j + 2].t === '=')) continue;
    // The right-hand side runs to the next /\ or \/ outside brackets, or, when the update is itself
    // a branch of an IF, to that branch's end.
    const rhs = [];
    const isIf = toks[j + 3]?.t === 'IF';
    for (let k = j + 3, depth = 0; k < toks.length; k++) {
      const t = toks[k];
      if (OPEN.has(t.t)) depth++;
      else if (CLOSE.has(t.t) && --depth < 0) break;
      else if (depth === 0 && (t.t === '/\\' || t.t === '\\/' || (!isIf && (t.t === 'THEN' || t.t === 'ELSE')))) break;
      rhs.push(t);
    }
    const literal = t => t?.k === 'str' ? JSON.parse(t.t) : null;
    if (rhs.length === 1 && literal(rhs[0]) != null) {
      values.add(literal(rhs[0]));
    } else if (fn && rhs[0]?.t === '[' && rhs[1]?.t === name && rhs[2]?.t === 'EXCEPT' && rhs.at(-1)?.t === ']' && rhs.at(-3)?.t === '=' && literal(rhs.at(-2)) != null) {
      values.add(literal(rhs.at(-2)));
    } else if (rhs[0]?.t === 'IF') {
      // Each THEN or ELSE branch should be a single string (or another IF).
      rhs.forEach((t, i) => {
        if (t.t !== 'THEN' && t.t !== 'ELSE') return;
        if (rhs[i + 1]?.t === 'IF') return;
        const branchEnds = !rhs[i + 2] || rhs[i + 2].t === 'ELSE';
        if (literal(rhs[i + 1]) != null && branchEnds) values.add(literal(rhs[i + 1]));
        else readable = false;
      });
    } else {
      readable = false;
    }
  }
  return { values, readable };
}
