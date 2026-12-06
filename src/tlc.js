// Reads TLC's console output: the result, the statistics and any error trace.

import { lex, code } from '../public/lexer.js';

const num = s => (s == null ? null : Number(String(s).replace(/,/g, '')));

export function looksLikeTlcOutput(text) {
  return /TLC2 Version|states generated|Model checking completed|Error: (Invariant|Deadlock|Temporal|Action)/.test(text);
}

export function parseTlcOutput(raw) {
  // Tool mode (-tool) wraps messages in @!@!@ markers; drop the markers and keep the text.
  const lines = raw.split(/\r?\n/).filter(l => !/^@!@!@(STARTMSG|ENDMSG)/.test(l));
  const text = lines.join('\n');
  // everystate writes TLC's banner but names itself, e.g. "TLC2 Version 2.19 ... (everystate 0.4.6)".
  const everystate = /\(everystate ([\w.-]+)\)/.exec(text)?.[1];
  const tlc = /TLC2 Version (\S+)/.exec(text)?.[1];
  const out = {
    version: tlc ?? null,
    engine: everystate ? `everystate ${everystate}` : tlc ? `TLC ${tlc}` : null,
    started: /Starting\.\.\. \(([^)]+)\)/.exec(text)?.[1] ?? null,
    workers: num(/with (\d+) workers?/.exec(text)?.[1]),
    completed: /Model checking completed\. No error has been found\./.test(text),
    error: null,
    generated: null, distinct: null, queue: null, depth: null, duration: null,
    trace: [],
  };
  const stats = /([\d,]+) states generated(?:[^,]*)?, ([\d,]+) distinct states found(?:[^,]*)?, ([\d,]+) states left on queue/.exec(text);
  if (stats) [out.generated, out.distinct, out.queue] = stats.slice(1).map(num);
  out.depth = num(/The depth of the complete state graph search is (\d+)/.exec(text)?.[1]);
  out.duration = /Finished in (\S+)/.exec(text)?.[1] ?? null;

  let m;
  if ((m = /Error: Invariant (\S+) is violated/.exec(text))) out.error = { kind: 'invariant', name: m[1] };
  else if ((m = /Error: Action property (\S+) is violated/.exec(text))) out.error = { kind: 'action', name: m[1] };
  else if (/Error: Temporal properties were violated/.test(text)) out.error = { kind: 'temporal', name: null };
  else if (/Error: Deadlock reached/.test(text)) out.error = { kind: 'deadlock', name: null };
  else if ((m = /^Error: (.+)$/m.exec(text))) out.error = { kind: 'other', name: null, ...otherError(lines) };

  out.trace = parseTrace(lines);
  return out;
}

const BOILERPLATE = /^(TLC2 Version|Running |Parsing file|Semantic processing|Starting\.\.\.|Computing initial|Finished computing|Implied-temporal|Finished in|\s*$)/;

// An error that isn't a property violation, such as a syntax error or a missing config. TLC prints the
// details around its "Error:" line: a syntax error just before it, a config problem just after.
function otherError(lines) {
  const at = lines.findIndex(l => l.startsWith('Error: '));
  const message = [lines[at].slice('Error: '.length)];
  for (let i = at + 1; i < lines.length && !BOILERPLATE.test(lines[i]); i++) message.push(lines[i].trim());
  const before = [];
  for (let i = at - 1; i >= 0 && !BOILERPLATE.test(lines[i]); i--) before.unshift(lines[i].trim());
  return { message: message.join(' '), detail: before.join('\n') || null };
}

function parseTrace(lines) {
  const steps = [];
  let current = null, lastVar = null;
  for (const line of lines) {
    let m;
    if ((m = /^(?:State )?(\d+): <(.+)>\s*$/.exec(line))) {
      current = { n: Number(m[1]), kind: 'state', action: parseAction(m[2]), vars: {} };
      steps.push(current);
      lastVar = null;
    } else if ((m = /^(?:State )?(\d+): Stuttering/.exec(line))) {
      steps.push({ n: Number(m[1]), kind: 'stuttering', action: null, vars: {} });
      current = null;
    } else if ((m = /^(?:State )?(\d+): Back to state:? (\d+)/.exec(line))) {
      steps.push({ n: Number(m[1]), kind: 'loop', loopTo: Number(m[2]), action: null, vars: {} });
      current = null;
    } else if (current && (m = /^(?:\/\\ )?([A-Za-z_]\w*) = (.*)$/.exec(line))) {
      lastVar = m[1];
      current.vars[lastVar] = m[2];
    } else if (current && lastVar && /^\s+\S/.test(line)) {
      current.vars[lastVar] += '\n' + line;
    } else if (current && line.trim() === '') {
      current = null;
    }
  }
  const first = steps.find(s => s.kind === 'state');
  if (first) first.action = { ...first.action, name: null, initial: true };
  steps.forEach((s, i) => {
    const values = Object.fromEntries(Object.entries(s.vars).map(([k, v]) => [k, parseValue(v)]));
    s.vars = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, show(v)]));
    const prev = steps.slice(0, i).reverse().find(p => p.kind === 'state');
    s.changes = s.kind === 'state' && prev ? diff(prev._values, values) : [];
    s._values = values;
  });
  steps.forEach(s => delete s._values);
  return steps;
}

// "<Initial predicate>", "<Next line 3, col 1 to line 5, col 9 of module M>", "<Act(p1) line ...>"
function parseAction(label) {
  if (/^Initial predicate$/.test(label)) return { name: null, initial: true };
  const m = /^(\S+?)(?:\((.*)\))? line (\d+), col (\d+) to line (\d+), col (\d+) of module (\S+)$/.exec(label);
  if (m) return { name: m[1], args: m[2] ?? null, line: Number(m[3]), endLine: Number(m[5]), module: m[7] };
  return { name: label };
}

// everystate's WebAssembly build reports only JSON. Rewrite it in TLC's format, so every result is
// read the same way. (It has no line numbers for actions, so the trace can't link to the source.)
export function tlcFromJson(json, engine = 'everystate') {
  const r = typeof json === 'string' ? JSON.parse(json) : json;
  const lines = [`TLC2 Version 2.19 (${engine})`];
  if (r.status === 'setup-error') {
    lines.push(r.message, `Error: ${r.kind === 'config' ? 'Problem with the model configuration.' : 'Parsing or semantic analysis failed.'}`);
    return lines.join('\n');
  }
  lines.push({
    ok: 'Model checking completed. No error has been found.',
    invariant: `Error: Invariant ${r.name} is violated.`,
    action: `Error: Action property ${r.name} is violated.`,
    deadlock: 'Error: Deadlock reached.',
    liveness: 'Error: Temporal properties were violated.',
    temporal: 'Error: Temporal properties were violated.',
  }[r.status] ?? `Error: ${r.message ?? r.status}`);
  if (r.trace?.length) {
    lines.push('Error: The behavior up to this point is:');
    r.trace.forEach((step, i) => {
      lines.push(`State ${i + 1}: <${step.action ?? 'Initial predicate'}>`);
      for (const [name, value] of Object.entries(step.state)) lines.push(`/\\ ${name} = ${value}`);
      lines.push('');
    });
  }
  if (r.generated != null) lines.push(`${r.generated} states generated, ${r.distinct} distinct states found, ${r.queue ?? 0} states left on queue.`);
  if (r.depth != null) lines.push(`The depth of the complete state graph search is ${r.depth}.`);
  return lines.join('\n');
}

/* ---------- TLC values ---------- */

export function parseValue(textValue) {
  const toks = code(lex(textValue));
  let i = 0;
  const peek = () => toks[i]?.t;
  const expect = t => { if (toks[i]?.t !== t) throw new Error(`expected ${t}`); i++; };
  const list = close => {
    const items = [];
    if (peek() === close) { i++; return items; }
    for (;;) {
      items.push(value());
      if (peek() === ',') { i++; continue; }
      expect(close);
      return items;
    }
  };
  function value() {
    const t = toks[i++];
    if (!t) throw new Error('end of value');
    if (t.t === '{') return { k: 'set', items: list('}') };
    if (t.t === '<<') return { k: 'seq', items: list('>>') };
    if (t.t === '[') {
      const fields = [];
      if (peek() === ']') { i++; return { k: 'rec', fields }; }
      for (;;) {
        const name = toks[i++].t;
        expect('|->');
        fields.push([name, value()]);
        if (peek() === ',') { i++; continue; }
        expect(']');
        return { k: 'rec', fields };
      }
    }
    if (t.t === '(') {
      const first = value();
      if (peek() !== ':>') { expect(')'); return first; }
      i++;
      const entries = [[first, value()]];
      while (peek() === '@@') {
        i++;
        const key = value();
        expect(':>');
        entries.push([key, value()]);
      }
      expect(')');
      return { k: 'fn', entries };
    }
    if (t.t === '-' && toks[i]?.k === 'num') return { k: 'atom', v: '-' + toks[i++].t };
    if (['str', 'num', 'id', 'kw'].includes(t.k)) return { k: 'atom', v: t.t };
    throw new Error(`unexpected ${t.t}`);
  }
  try {
    const v = value();
    if (i !== toks.length) throw new Error('trailing input');
    return v;
  } catch {
    return { k: 'atom', v: textValue.trim().replace(/\s+/g, ' ') };
  }
}

export function show(v) {
  switch (v.k) {
    case 'set': return `{${v.items.map(show).join(', ')}}`;
    case 'seq': return `<<${v.items.map(show).join(', ')}>>`;
    case 'rec': return `[${v.fields.map(([f, x]) => `${f} |-> ${show(x)}`).join(', ')}]`;
    case 'fn': return `(${v.entries.map(([k, x]) => `${show(k)} :> ${show(x)}`).join(' @@ ')})`;
    default: return v.v;
  }
}

// What changed between two states, as precisely as the values allow.
export function diff(before, after) {
  const changes = [];
  for (const name of Object.keys(after)) {
    const a = before[name], b = after[name];
    if (!a) { changes.push({ path: name, to: show(b) }); continue; }
    if (show(a) === show(b)) continue;
    if (a.k === b.k && (a.k === 'fn' || a.k === 'rec')) {
      const pairs = v => new Map(v.k === 'fn' ? v.entries.map(([k, x]) => [show(k), x]) : v.fields);
      const pa = pairs(a), pb = pairs(b);
      if (pa.size === pb.size && [...pa.keys()].every(k => pb.has(k))) {
        for (const [k, x] of pb) {
          if (show(pa.get(k)) !== show(x)) {
            changes.push({ path: a.k === 'fn' ? `${name}[${k}]` : `${name}.${k}`, from: show(pa.get(k)), to: show(x) });
          }
        }
        continue;
      }
    }
    if (a.k === 'set' && b.k === 'set') {
      const sa = new Set(a.items.map(show)), sb = new Set(b.items.map(show));
      changes.push({ path: name, added: [...sb].filter(x => !sa.has(x)), removed: [...sa].filter(x => !sb.has(x)) });
      continue;
    }
    changes.push({ path: name, from: show(a), to: show(b) });
  }
  return changes;
}
