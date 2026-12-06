import { lex, SYMBOLS } from './lexer.js';

const $main = document.getElementById('main');
const $tabs = document.getElementById('tabs');
const $crumb = document.getElementById('crumb');

const prefs = {
  get symbols() { try { return localStorage.getItem('tla-viewer:symbols') !== '0'; } catch { return true; } },
  set symbols(on) { try { localStorage.setItem('tla-viewer:symbols', on ? '1' : '0'); } catch { /* storage unavailable */ } },
};

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
const fmt = n => (n == null ? '?' : n.toLocaleString('en-US'));
const paragraphs = text => text ? text.split('\n\n').map(p => `<p>${esc(p)}</p>`).join('') : '';
const specHref = (id, tab = 'overview', line) => `#/spec/${encodeURIComponent(id)}/${tab}${line ? `/${line}` : ''}`;

const STATUS = { holds: 'Holds', held: 'Held until the check stopped', violated: 'Violated', unchecked: 'Not checked' };
const STATUS_SHORT = { holds: 'holds', held: 'held until the check stopped', violated: 'violated', unchecked: 'not checked' };
const RESULT = { ok: 'No errors', error: 'Error found', unknown: 'Incomplete run' };
const headline = r => r.error?.name ? `<code>${esc(r.error.name)}</code> is violated.` : esc(r.headline);

/* ---------- TLA+ rendering ---------- */

// Everything the open spec defines, by name: constants, variables and definitions.
let names = new Map();

function nameIndex(spec) {
  const lines = spec.source.split('\n');
  const index = new Map();
  for (const c of spec.constants) index.set(c.name, { kind: 'constant', ...c });
  for (const v of spec.variables) index.set(v.name, { kind: 'variable', ...v });
  for (const d of spec.definitions) {
    index.set(d.name, {
      kind: d.role, name: d.name, params: d.params, line: d.line, doc: d.doc,
      text: lines.slice(d.line - 1, d.endLine).join('\n'),
      action: spec.actions.find(a => a.name === d.name),
      property: spec.properties.find(p => p.name === d.name),
    });
  }
  // Which definitions mention each name.
  const uses = new Map();
  for (const d of spec.definitions) {
    for (const t of lex(index.get(d.name).text)) {
      if (t.k !== 'id' || t.t === d.name || !index.has(t.t)) continue;
      if (!uses.has(t.t)) uses.set(t.t, new Set());
      uses.get(t.t).add(d.name);
    }
  }
  for (const [name, entry] of index) entry.usedIn = [...(uses.get(name) ?? [])];
  return index;
}

const refHTML = (name, e, declared) =>
  `<span class="t-ref" data-name="${esc(name)}"${declared ? ' data-declared' : ''} tabindex="0">${e}</span>`;

function tokenHTML(t, part, symbols, fixedWidth, refs = false, declared = false) {
  const e = esc(part);
  switch (t.k) {
    case 'id': return refs && names.has(t.t) ? refHTML(t.t, e, declared) : e;
    case 'com': return `<span class="t-com">${e}</span>`;
    case 'str': return `<span class="t-str">${e}</span>`;
    case 'kw': return `<span class="t-kw">${e}</span>`;
    case 'rule': return `<span class="t-rule">${e}</span>`;
    case 'prime': return `<span class="t-prime">${symbols ? '′' : e}</span>`;
    case 'op':
      if (!symbols || !SYMBOLS[t.t]) return `<span class="t-op">${e}</span>`;
      return fixedWidth
        ? `<span class="t-op sym" style="--w:${t.t.length}">${SYMBOLS[t.t]}</span>`
        : `<span class="t-op">${SYMBOLS[t.t]}</span>`;
    default: return e;
  }
}

// A formula on one line, with symbols for operators.
function tla(text, { refs = true } = {}) {
  if (!text) return '';
  return `<span class="f">${lex(text).map(t => t.k === 'ws' ? ' ' : tokenHTML(t, t.t, true, false, refs)).join('')}</span>`;
}

// Source with line numbers. Symbols keep the width of their ASCII form so alignment survives.
// `module` says the text is a slice of the module starting at line `first`, so the place where a
// name is declared can be told apart from the places that use it.
// `run` highlights lines, `broken` marks them as where something fails, and `notes` (line -> HTML)
// annotates them; the source view uses them to show a step of the counterexample.
function codeBlock(text, first = 1, { symbols = true, anchors = false, mark = null, refs = true, module = true, run = null, broken = null, notes = null } = {}) {
  const lines = [''];
  for (const t of lex(text)) {
    const declared = module && t.k === 'id' && names.get(t.t)?.line === first + t.line - 1;
    t.t.split('\n').forEach((part, i) => {
      if (i > 0) lines.push('');
      if (part) lines[lines.length - 1] += tokenHTML(t, part, symbols, true, refs, declared);
    });
  }
  return `<div class="code">${lines.map((l, i) => {
    const n = first + i;
    const cls = `${n === mark ? ' mark' : ''}${run?.has(n) ? ' run' : ''}${broken?.has(n) ? ' broken' : ''}`;
    const note = notes?.get(n);
    return `<div class="ln${cls}"${anchors ? ` id="L${n}"` : ''}><span class="no">${n}</span><code>${l}</code>${note ? `<span class="ann">${note}</span>` : ''}</div>`;
  }).join('')}</div>`;
}

/* ---------- data ---------- */

async function api(path) {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `${res.status} ${res.statusText}`);
  return res.json();
}

/* ---------- views ---------- */

function viewList({ root, specs }) {
  setChrome(`${root}/`, null);
  if (!specs.length) {
    return `<div class="head"><h1>No specs yet</h1><p class="intro">There are no <code>.tla</code> files in <code>${esc(root)}/</code>. Add one and this page will update.</p></div>`;
  }
  return `
  <div class="head">
    <h1>Specs</h1>
    <p class="intro">${plural(specs.length, 'spec')} in <code>${esc(root)}/</code>.</p>
  </div>
  <div class="specs">
    ${specs.map(s => `
      <a class="spec-card" href="${specHref(s.id)}">
        <div><h2>${esc(s.module || s.id)}</h2><div class="path">${esc(s.id)}</div></div>
        ${resultStatus(s.result, s.checking)}
        ${s.summary ? `<p>${esc(s.summary)}</p>` : ''}
        <div class="counts">${plural(s.counts.variables, 'variable')} · ${plural(s.counts.actions, 'action')} · ${plural(s.counts.properties, 'property', 'properties')}${s.counts.models > 1 ? ` · ${s.counts.models} models` : ''}</div>
      </a>`).join('')}
  </div>`;
}

function resultStatus(result, checking = false) {
  if (checking) return '<span class="status running">Checking</span>';
  if (!result) return '<span class="status none">Not checked</span>';
  return `<span class="status ${result.status}">${RESULT[result.status]}</span>`;
}

function viewOverview(spec) {
  const file = spec.files.tla.split('/').pop();
  return `
  <div class="head">
    <h1>${esc(spec.module)}</h1>
    <div class="meta">
      <code>${esc(spec.files.tla)}</code>
      ${spec.files.cfg ? `<span>model <code>${esc(spec.files.cfg.split('/').pop())}</code></span>` : ''}
      ${spec.extends.length ? `<span>extends ${spec.extends.map(esc).join(', ')}</span>` : ''}
    </div>
    ${spec.doc ? `<div class="lead doc">${paragraphs(spec.doc)}</div>` : ''}
  </div>
  ${spec.error ? `<p class="notice">This spec couldn’t be fully read (${esc(spec.error)}). The source is still available.</p>` : ''}
  ${resultCard(spec, file)}
  ${spec.constants.length ? `
  <section>
    <h2>Constants</h2>
    <p>Parameters of the spec. The model sets their values for TLC.</p>
    <div class="rows">${spec.constants.map(c => `
      <div class="row"><span class="id">${esc(c.name)}</span><div>
        ${c.doc ? `<div>${esc(c.doc)}</div>` : ''}
        <div class="facts">${c.value != null ? `<div><span class="label">Model</span>${tla(`${c.name} = ${c.value}`)}</div>` : '<div class="muted">Not set by a model</div>'}</div>
      </div></div>`).join('')}
    </div>
  </section>` : ''}
  <section>
    <h2>State</h2>
    <p>${spec.variables.length ? `${plural(spec.variables.length, 'variable')} describe${spec.variables.length === 1 ? 's' : ''} the system at any moment.` : 'This module declares no variables.'}</p>
    ${spec.variables.length ? `<div class="rows">${spec.variables.map(v => `
      <div class="row"><span class="id">${esc(v.name)}</span><div>
        ${v.doc ? `<div>${esc(v.doc)}</div>` : ''}
        <div class="facts">
          ${v.type ? `<div><span class="label">Type</span>${tla(v.type)}</div>` : ''}
          ${v.init ? `<div><span class="label">Starts</span>${tla(v.init)}</div>` : ''}
        </div>
      </div></div>`).join('')}
    </div>` : ''}
  </section>
  ${spec.lifecycles.length ? `
  <section>
    <h2>How values change</h2>
    <p>Which actions move these variables from one value to another, read from the actions’ conditions and updates.</p>
    ${spec.lifecycles.map(lifecycle).join('')}
  </section>` : ''}
  ${actionsSection(spec)}`;
}

function resultCard(spec, file) {
  const r = spec.result;
  const base = file.replace(/\.tla$/, '');
  let body;
  if (!r) {
    body = `<div class="result-main"><div>
      <span class="status ${spec.check?.status === 'running' ? 'running' : 'none'}">${spec.check?.status === 'running' ? 'Checking' : 'Not checked'}</span>
      <span>${spec.check?.status === 'running' ? `Exploring every reachable state of ${esc(spec.module)}.` : 'Nothing has checked this spec yet.'}</span>
    </div></div>`;
  } else {
    const others = spec.properties.filter(p => p.status !== 'violated');
    const s = r.stats;
    body = `
    <div class="result-main">
      <div>
        <span class="status ${r.status}">${RESULT[r.status]}</span>
        <span class="result-title">${headline(r)}</span>
        ${r.error?.kind === 'other' && r.detail ? `<pre class="detail">${esc(r.detail)}</pre>` : r.detail ? `<span>${esc(r.detail)}</span>` : ''}
      </div>
      ${spec.trace.length ? `<a class="btn" href="${specHref(spec.id, 'trace')}">See the trace →</a>`
        : r.status === 'ok' ? `<a class="btn secondary" href="${specHref(spec.id, 'source')}">Step through an example run →</a>` : ''}
    </div>
    ${r.error?.kind === 'other' ? '' : `<div class="result-rest">
      ${others.map(p => `<span class="status ${p.status}"><code>${esc(p.name)}</code>&nbsp;${STATUS_SHORT[p.status]}</span>`).join('')}
      <span class="stats">${fmt(s.distinct)} distinct states · depth ${fmt(s.depth)}${s.duration ? ` · ${esc(s.duration)}` : ''}</span>
    </div>`}`;
  }
  return `<div class="result ${r && spec.check?.status !== 'running' ? r.status : ''}">${body}${checkRow(spec, base)}</div>`;
}

// Who produced the result, and running the check (again).
function checkRow(spec, base) {
  const c = spec.check;
  const run = label => `<button class="btn${spec.result ? ' secondary' : ''}" data-check="${esc(spec.id)}">${label}</button>`;
  if (c?.status === 'running') {
    return `<div class="check-row"><span class="status running">Checking with ${esc(spec.checker)}</span>
      <span class="elapsed" data-since="${c.startedAt}">${elapsed(c.startedAt)}</span>
      <button class="link" data-cancel="${esc(spec.id)}">Cancel</button></div>`;
  }
  if (!spec.files.cfg) {
    return `<div class="check-row">Add <code>${esc(base)}.cfg</code> next to the spec to say what to check, then run it here.</div>`;
  }
  const engine = spec.result?.stats.engine;
  const from = spec.resultFrom === 'viewer' ? `Checked with ${esc(engine ?? spec.checker)} ${ago(c.finishedAt)}.`
    : spec.resultFrom === 'file' ? `From <code>${esc(spec.files.output.split('/').pop())}</code>${engine ? `, written by ${esc(engine)}` : ''}.`
    : `Runs ${esc(spec.checker)}, a TLC-compatible checker. No Java needed.`;
  return `<div class="check-row">
    ${spec.result ? '' : run('Run check')}
    ${c?.stale ? '<span class="stale">The spec has changed since this check.</span>' : ''}
    ${c?.error ? `<span class="stale">The check couldn’t run: ${esc(c.error)}</span>` : ''}
    ${state.checkError?.id === spec.id ? `<span class="stale">${esc(state.checkError.message)}</span>` : ''}
    <span>${from}</span>
    ${spec.result ? run(c?.stale ? 'Run again' : spec.resultFrom === 'viewer' ? 'Run again' : 'Run check') : ''}
  </div>`;
}

function elapsed(since) {
  const s = Math.max(0, Math.round((Date.now() - since) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function ago(at) {
  const s = Math.round((Date.now() - at) / 1000);
  return s < 45 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
}

function lifecycle(l) {
  const val = (v, cls = '') => `<span class="val ${cls}">${esc(v)}</span>`;
  return `<div class="life">
    <h3>${esc(l.variable)}${l.perKey ? '[…]' : ''}<span>starts as ${l.initial ? val(l.initial, 'initial') : 'unknown'}</span></h3>
    <div class="moves">${l.transitions.map(t => `
      <div class="move">
        ${t.from === null ? val('any value', 'any') : val(t.from)}
        <span class="arrow">→</span>
        ${val(t.to)}
        <span class="by">${t.actions.map(esc).join(', ')}</span>
      </div>`).join('')}
      ${l.unclear.length ? `<p class="unclear">${l.transitions.length ? 'Also changed by' : 'Changed by'} ${l.unclear.map(a => `<code>${esc(a)}</code>`).join(', ')}, in ways the viewer can’t read.</p>` : ''}
    </div>
  </div>`;
}

function actionsSection(spec) {
  if (!spec.actions.length) {
    return `<section><h2>Actions</h2><p>${spec.spec.next ? `Couldn’t break <code>${esc(spec.spec.next)}</code> into actions. See the source.` : 'No next-state relation found.'}</p></section>`;
  }
  const sp = spec.spec;
  const intro = [
    sp.init ? `Behaviors start in <code>${esc(sp.init)}</code>.` : '',
    sp.next ? `Every step is one of these actions from <code>${esc(sp.next)}</code>${sp.vars ? `, or a step that changes none of ${tla(sp.vars)}` : ''}.` : '',
    sp.fairness.length ? `Fairness: ${sp.fairness.map(tla).join(', ')}.` : '',
  ].join(' ');
  const groups = [];
  for (const a of spec.actions) {
    const key = a.context.join(' / ');
    let g = groups.find(x => x.key === key);
    if (!g) groups.push(g = { key, context: a.context, actions: [] });
    g.actions.push(a);
  }
  const heading = ctx => ctx.map(c => c.startsWith('\\E ') ? `for some ${tla(c.slice(3))}` : `in ${esc(c)}`).join(', ');
  return `<section>
    <h2>Actions</h2>
    <p class="spec-line">${intro} Open one to see what it needs and what it changes.</p>
    ${groups.map(g => `
      ${groups.length > 1 ? `<h3 class="group">${g.context.length ? heading(g.context) : 'Directly'}</h3>` : ''}
      <div>${g.actions.map(a => actionRow(spec, a)).join('')}</div>`).join('')}
  </section>`;
}

function actionRow(spec, a) {
  if (!a.name) {
    return `<details class="act"><summary><span class="id">(unnamed step)</span><span class="what derived">Written inline in ${esc(spec.spec.next)}</span><span class="chev">›</span></summary>
      <div class="act-body">${tla(a.inline)}</div></details>`;
  }
  const changes = a.writes.length ? `Changes ${a.writes.map(esc).join(', ')}` : 'Changes nothing';
  return `<details class="act">
    <summary>
      <span class="id">${esc(a.name)}${a.params ? `(${esc(a.params)})` : ''}</span>
      <span class="what">${a.doc ? esc(a.doc) : `<span class="derived">${changes}</span>`}</span>
      <span class="chev" aria-hidden="true">›</span>
    </summary>
    <div class="act-body">
      ${a.binders.length ? `<div class="clause"><span class="clause-label muted">Picks</span><ul>${a.binders.map(b => `<li>${tla(b)}</li>`).join('')}</ul></div>` : ''}
      <div class="clause when"><span class="clause-label">When</span><ul>${a.guards.length ? a.guards.map(g => `<li>${tla(g.text)}</li>`).join('') : '<li class="muted">Always possible</li>'}</ul></div>
      <div class="clause then"><span class="clause-label">Then</span><ul>${a.effects.length ? a.effects.map(e => `<li>${tla(e.text)}</li>`).join('') : '<li class="muted">No updates</li>'}</ul></div>
      ${a.unchanged.length ? `<div class="clause keep"><span class="clause-label">Keeps</span><ul><li><code>${a.unchanged.map(esc).join(', ')}</code></li></ul></div>` : ''}
      <a class="link" href="${specHref(spec.id, 'source', a.line)}">Line ${a.line} in the source</a>
    </div>
  </details>`;
}

function viewProperties(spec) {
  if (!spec.properties.length) {
    return `<div class="head"><h1>Properties</h1><p class="intro">No invariants or properties found. List them in ${spec.files.cfg ? `<code>${esc(spec.files.cfg)}</code>` : 'a <code>.cfg</code> file next to the spec'} with <code>INVARIANT</code> or <code>PROPERTY</code>.</p></div>`;
  }
  const order = { violated: 0, held: 1, holds: 2, unchecked: 3 };
  const source = spec.files.cfg ? `listed in <code>${esc(spec.files.cfg.split('/').pop())}</code>` : 'found in the module (there is no model config)';
  return `
  <div class="head">
    <h1>Properties</h1>
    <p class="intro">What the spec says must always be true (invariants) or must happen over time (temporal properties), ${source}.</p>
  </div>
  <div class="props">
    ${[...spec.properties].sort((a, b) => order[a.status] - order[b.status]).map(p => `
      <article class="prop ${p.status}">
        <div class="prop-head"><h2>${esc(p.name)}<span class="kind">${p.kind === 'invariant' ? 'Invariant' : 'Temporal property'}</span></h2><span class="status ${p.status}">${STATUS[p.status]}</span></div>
        ${p.doc ? `<div class="doc">${paragraphs(p.doc)}</div>` : ''}
        ${p.line ? codeBlock(p.text, p.line) : `<p class="muted">No definition named <code>${esc(p.name)}</code> in this module.</p>`}
        <div class="foot"><span>${esc(p.note)}</span>${p.status === 'violated' && spec.trace.length ? `<a class="link" href="${specHref(spec.id, 'trace')}">See the trace →</a>` : ''}</div>
      </article>`).join('')}
  </div>`;
}

function viewTrace(spec) {
  const r = spec.result;
  const last = spec.trace.length - 1;
  const actionLabel = a => a?.initial || !a ? 'Initial state' : `${a.name}${a.args ? `(${a.args})` : ''}`;
  const value = text => tla(text);
  const verdict = () => {
    const err = r?.error;
    if (!err) return '';
    if (err.kind === 'invariant' || err.kind === 'action') return `<code>${esc(err.name)}</code> is false in this state.`;
    if (err.kind === 'deadlock') return 'No action can happen in this state, so the system is stuck.';
    return esc(r.headline);
  };
  return `
  <div class="head">
    <h1>${r ? headline(r) : 'Trace'}</h1>
    <p class="intro">The behavior the check found, one step at a time. Each step lists only what changed.</p>
    <p><a class="btn" href="${specHref(spec.id, 'source')}">Step through it with the source →</a></p>
  </div>
  <ol class="steps">
    ${spec.trace.map((st, i) => {
      if (st.kind === 'stuttering') return `<li class="step"><span class="n">${st.n}</span><div class="step-title">Stuttering: nothing changes from here on.</div></li>`;
      if (st.kind === 'loop') return `<li class="step"><span class="n">${st.n}</span><div class="step-title">Back to state ${st.loopTo}, repeating forever.</div></li>`;
      const a = st.action;
      const changes = i === 0
        ? Object.entries(st.vars).map(([k, v]) => `<li><span class="path">${esc(k)}</span><span>=</span><span>${value(v)}</span></li>`).join('')
        : st.changes.map(c => c.added
          ? `<li><span class="path">${esc(c.path)}</span>${c.added.map(x => `<span class="tag">gains</span><span class="to">${value(x)}</span>`).join('')}${c.removed.map(x => `<span class="tag">loses</span><span class="from">${value(x)}</span>`).join('')}</li>`
          : `<li><span class="path">${esc(c.path)}</span>${c.from != null ? `<span class="from">${value(c.from)}</span><span class="tag">→</span>` : ''}<span class="to">${value(c.to)}</span></li>`).join('');
      return `<li class="step${i === last && r?.status === 'error' ? ' last' : ''}">
        <span class="n">${st.n}</span>
        <div class="step-title">
          <span class="id">${esc(actionLabel(a))}</span>
          ${a?.line && (!a.module || a.module === spec.module) ? `<a class="link" href="${specHref(spec.id, 'source', a.line)}">line ${a.line}</a>` : ''}
        </div>
        <ul class="changes">${changes || '<li class="muted">Nothing changed.</li>'}</ul>
        ${i > 0 ? `<details><summary>Full state</summary><dl class="state">${Object.entries(st.vars).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${value(v)}</dd>`).join('')}</dl></details>` : ''}
        ${i === last && r?.status === 'error' ? `<p class="verdict">${verdict()}</p>` : ''}
      </li>`;
    }).join('')}
  </ol>`;
}

// The source, with a run alongside: the counterexample when there is one, otherwise an example run
// that everystate makes up at random. ← and → step through it, and the source shows what each step
// did. Everything needed is in the run, so stepping is instant.
const stepper = { key: null, at: 0 };
const traceStates = spec => spec.trace.filter(s => s.kind === 'state');
// Example runs by spec, model and version of the files: { trace, ended, seed, length }, { error }, or 'loading'.
const examples = new Map();
const exampleKey = spec => `${spec.id}#${spec.model}#${spec.version}`;

function runFor(spec) {
  const counterexample = traceStates(spec);
  if (counterexample.length) return { kind: 'counterexample', key: `${spec.id}#${spec.model}#c`, steps: counterexample };
  if (!spec.files.cfg) return null;
  const key = exampleKey(spec);
  const ex = examples.get(key);
  if (!ex) loadExample(spec);
  if (!ex || ex === 'loading') return { kind: 'example', key, loading: true, steps: [] };
  if (ex.error) return { kind: 'example', key, error: ex.error, steps: [] };
  return { kind: 'example', key: `${key}#${ex.seed}`, steps: ex.trace.filter(s => s.kind === 'state'), ended: ex.ended, length: ex.length };
}

async function loadExample(spec) {
  const key = exampleKey(spec);
  examples.set(key, 'loading');
  try {
    const res = await fetch(`/api/example?id=${encodeURIComponent(spec.id)}&model=${encodeURIComponent(spec.model ?? '')}`, { method: 'POST', headers: { 'X-TLA-Viewer': '1' } });
    examples.set(key, await res.json());
  } catch (err) {
    examples.set(key, { error: err.message });
  }
  if (lastSpec && exampleKey(lastSpec) === key && parseRoute().tab === 'source') paintSource();
}

function viewSource(spec, line, file) {
  const symbols = prefs.symbols;
  const showCfg = file === 'cfg' && spec.cfgSource != null;
  const run = showCfg ? null : runFor(spec);
  const steps = run?.steps ?? [];
  if (stepper.key !== run?.key) Object.assign(stepper, { key: run?.key ?? null, at: 0 });
  stepper.at = Math.min(stepper.at, Math.max(0, steps.length - 1));
  const focus = steps.length ? annotateStep(spec, steps, stepper.at, { markInvariant: run.kind === 'counterexample' }) : {};
  const code = codeBlock(showCfg ? spec.cfgSource : spec.source, 1, {
    symbols, anchors: true, mark: showCfg ? null : line, module: !showCfg, run: focus.run, broken: focus.broken, notes: focus.notes,
  });
  const alongside = !run ? '' : run.kind === 'counterexample' ? ' alongside the counterexample.' : ' alongside an example run.';
  return `
  <div class="head">
    <h1>Source</h1>
    <p class="intro"><code>${esc(showCfg ? spec.files.cfg : spec.files.tla)}</code>${alongside}${steps.length ? ' Step through it with ← and →.' : ''}</p>
  </div>
  <div class="toolbar">
    ${spec.cfgSource != null ? `<div class="toggle" role="group" aria-label="File">
      <button data-file="tla" aria-pressed="${!showCfg}">${esc(spec.files.tla.split('/').pop())}</button><button data-file="cfg" aria-pressed="${showCfg}">${esc(spec.files.cfg.split('/').pop())}</button>
    </div>` : ''}
    <div class="toggle" role="group" aria-label="Operators">
      <button data-symbols="1" aria-pressed="${symbols}">Symbols</button><button data-symbols="0" aria-pressed="${!symbols}">ASCII</button>
    </div>
  </div>
  ${run ? `<div class="stepper">
    <section class="ex-source" id="ex-source" data-focus="${focus.first ?? ''}">${code}</section>
    <aside class="ex-side" id="ex-side" aria-live="polite">${stepperPanel(spec, run)}</aside>
  </div>` : code}`;
}

function stepperPanel(spec, run) {
  if (run.loading) return '<p class="muted">Making an example run…</p>';
  if (run.error) return `<p class="notice">Couldn’t make an example run: ${esc(run.error)}</p><p><button class="btn secondary" data-example="again">Try again</button></p>`;
  const { steps } = run;
  const at = stepper.at;
  const step = steps[at];
  const label = s => s.action?.name ? `${s.action.name}${s.action.args ? `(${s.action.args})` : ''}` : 'Initial state';
  let banner = '', note = '', broken = null;
  if (run.kind === 'counterexample') {
    const err = spec.result?.error;
    broken = err?.name && (err.kind === 'invariant' || err.kind === 'action') ? steps.length : null;
    banner = broken
      ? at + 1 === broken ? `<code>${esc(err.name)}</code> is false in this state.`
        : `<code>${esc(err.name)}</code> breaks at state ${broken}, further along this run.`
      : err?.kind === 'deadlock' ? (at === steps.length - 1 ? 'No action can happen in this state: the system is stuck.' : `The system gets stuck at state ${steps.length}.`)
      : spec.result ? esc(spec.result.headline) : '';
  } else {
    note = `<p class="ex-note">${spec.trace.length ? '' : 'No counterexample, so here is an example run instead. '}everystate chose each step at random; steps that change nothing are left out.
      ${run.ended === 'deadlock' ? ` After state ${steps.length}, no action can happen.` : ` It stops after ${run.length} steps.`}</p>
      <p><button class="btn secondary" data-example="again">Another run</button></p>`;
  }
  const loop = run.kind === 'counterexample' && spec.trace.find(s => s.kind === 'loop');
  return `
    ${banner ? `<p class="ex-violation">${banner}</p>` : ''}
    ${note}
    <div class="ex-nav">
      <button class="btn secondary" data-step-to="${at - 1}" aria-label="Previous state" ${at > 0 ? '' : 'disabled'}>←</button>
      <span>State <b>${at + 1}</b> of ${steps.length}</span>
      <button class="btn secondary" data-step-to="${at + 1}" aria-label="Next state" ${at < steps.length - 1 ? '' : 'disabled'}>→</button>
    </div>
    <ol class="ex-path">${steps.map((s, i) => `<li><button data-step-to="${i}" class="${i > at ? 'ahead' : ''}${i + 1 === broken ? ' broken' : ''}" ${i === at ? 'aria-current="step"' : ''}><span class="n">${i + 1}</span>${esc(label(s))}</button></li>`).join('')}</ol>
    ${loop ? `<p class="muted">After state ${steps.length}, the behavior goes back to state ${loop.loopTo} and repeats.</p>` : ''}
    <section>
      <h3 class="group">State ${at + 1}${at ? `, after <code>${esc(label(step))}</code>` : ''}</h3>
      <dl class="state">${Object.entries(step.vars).map(([k, v]) => `<dt${step.changes.some(c => c.path.split(/[[.]/)[0] === k) ? ' class="changed"' : ''}>${esc(k)}</dt><dd>${tla(v)}</dd>`).join('')}</dl>
    </section>`;
}

// What to highlight in the source for state `at`: the action that led to it, with notes on its lines
// (the values its parameters took, the conditions that held, what each update produced), or the
// initial predicate for the first state; and, in a counterexample's last state, the broken invariant.
function annotateStep(spec, steps, at, { markInvariant = false } = {}) {
  const step = steps[at];
  const run = new Set(), broken = new Set(), notes = new Map();
  const add = (line, html) => line && notes.set(line, notes.has(line) ? `${notes.get(line)} · ${html}` : html);
  const lines = (from, to, set) => { for (let l = from; l <= to; l++) set.add(l); };
  const def = name => spec.definitions.find(d => d.name === name);
  let first = null;
  if (!step.action?.name) {
    const init = def(spec.spec.init);
    if (init) { lines(init.line, init.endLine, run); add(init.line, 'the starting state'); first = init.line; }
  } else {
    const action = spec.actions.find(a => a.name === step.action.name);
    const d = def(step.action.name);
    if (action && d) {
      lines(d.line, d.endLine, run);
      first = d.line;
      const args = splitArgs(step.action.args ?? '');
      const params = splitArgs(action.params);
      if (params.length && params.length === args.length) add(d.line, params.map((p, i) => tla(`${p} = ${args[i]}`, { refs: false })).join(', '));
      for (const g of action.guards) add(g.line, '<span class="ann-ok">✓ held</span>');
      for (const e of action.effects) {
        const changes = step.changes.filter(c => e.writes.includes(c.path.split(/[[.]/)[0]));
        add(e.line, changes.length ? changes.map(c => c.added
          ? `${esc(c.path)} gains ${c.added.map(x => tla(x, { refs: false })).join(', ')}`
          : `${esc(c.path)} → ${tla(c.to, { refs: false })}`).join(' · ') : 'no change');
      }
      for (const l of action.keepLines) add(l, 'unchanged');
    } else if (step.action.line && (!step.action.module || step.action.module === spec.module)) {
      // An action the reader didn't break down: highlight the lines TLC names.
      lines(step.action.line, step.action.endLine ?? step.action.line, run);
      first = step.action.line;
    }
  }
  const err = spec.result?.error;
  const invariant = markInvariant && err?.name && at === steps.length - 1 ? def(err.name) : null;
  if (invariant) {
    lines(invariant.line, invariant.endLine, broken);
    add(invariant.line, '<span class="ann-bad">✗ false in this state</span>');
  }
  return { run, broken, notes, first };
}

function splitArgs(text) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of text) {
    if ('([{<'.includes(ch)) depth++;
    if (')]}>'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function stepTo(at) {
  const steps = lastSpec ? runFor(lastSpec)?.steps ?? [] : [];
  if (!steps.length || at < 0 || at >= steps.length || at === stepper.at) return;
  stepper.at = at;
  paintSource();
}

// Re-renders the source view from the spec already loaded, keeping the page where it is, and brings
// the step's lines into view if they aren't.
function paintSource() {
  const scroll = window.scrollY;
  $main.innerHTML = viewSource(lastSpec, null, state.file);
  window.scrollTo(0, scroll);
  const first = Number(document.getElementById('ex-source')?.dataset.focus);
  const line = first && document.getElementById(`L${first}`);
  if (line) {
    const r = line.getBoundingClientRect();
    if (r.top < 120 || r.bottom > innerHeight - 40) line.scrollIntoView({ block: 'center' });
  }
}

document.addEventListener('keydown', e => {
  if (!document.getElementById('ex-side') || e.metaKey || e.ctrlKey || e.altKey || /input|textarea|select/i.test(e.target.tagName)) return;
  const steps = runFor(lastSpec)?.steps ?? [];
  const moves = { ArrowLeft: stepper.at - 1, ArrowRight: stepper.at + 1, Home: 0, End: steps.length - 1 };
  if (e.key in moves) { e.preventDefault(); stepTo(moves[e.key]); }
});

/* ---------- shell ---------- */

function setChrome(crumb, spec, tab) {
  $crumb.textContent = crumb;
  if (!spec) { $tabs.innerHTML = ''; return; }
  const tabs = [
    ['overview', 'Overview'],
    ['properties', 'Properties', spec.properties.length],
    ...(spec.trace.length ? [['trace', 'Trace', spec.trace.length]] : []),
    ['source', 'Source'],
  ];
  $tabs.innerHTML = tabs.map(([id, label, n]) =>
    `<a href="${specHref(spec.id, id)}"${id === tab ? ' aria-current="page"' : ''}>${label}${n != null ? `<span class="n">${n}</span>` : ''}</a>`).join('')
    + (spec.models.length > 1 ? `<label class="model-pick">Model <select data-model aria-label="Model">${spec.models.map(m =>
      `<option value="${esc(m.name)}"${m.name === spec.model ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>` : '');
}

// `models` remembers the model picked for each spec while the page is open.
const state = { file: 'tla', checkError: null, models: new Map() };
const modelParam = id => state.models.has(id) ? `&model=${encodeURIComponent(state.models.get(id))}` : '';
let lastSpec = null;

async function check(id, method) {
  state.checkError = null;
  const res = await fetch(`/api/check?id=${encodeURIComponent(id)}${modelParam(id)}`, { method, headers: { 'X-TLA-Viewer': '1' } });
  if (!res.ok) state.checkError = { id, message: (await res.json().catch(() => ({}))).error || `${res.status} ${res.statusText}` };
  render({ keepScroll: true });
}

setInterval(() => {
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = elapsed(Number(el.dataset.since));
}, 1000);

function parseRoute() {
  // #/spec/<id>/<tab>, and for the source a line to show: #/spec/<id>/source/57.
  const m = /^#\/spec\/([^/]+)(?:\/(\w+))?(?:\/(\d+))?$/.exec(location.hash);
  if (!m) return { page: 'list' };
  return { page: 'spec', id: decodeURIComponent(m[1]), tab: m[2] || 'overview', line: m[3] ? Number(m[3]) : null };
}

async function render({ keepScroll = false } = {}) {
  const route = parseRoute();
  const scroll = window.scrollY;
  hideCard();
  try {
    if (route.page === 'list') {
      $main.classList.remove('wide');
      names = new Map();
      document.title = 'TLA Viewer';
      $main.innerHTML = viewList(await api('/api/specs'));
    } else {
      const spec = await api(`/api/spec?id=${encodeURIComponent(route.id)}${modelParam(route.id)}`);
      names = nameIndex(spec);
      card.specId = spec.id;
      const tab = route.tab === 'trace' && !spec.trace.length ? 'overview' : route.tab;
      document.title = `${spec.module} · TLA Viewer`;
      setChrome(spec.id, spec, tab);
      const views = { overview: viewOverview, properties: viewProperties, trace: viewTrace, source: s => viewSource(s, route.line, state.file) };
      lastSpec = spec;
      $main.classList.toggle('wide', tab === 'source' && !!spec.files.cfg && state.file !== 'cfg');
      $main.innerHTML = (views[tab] || viewOverview)(spec);
      if (tab === 'source' && route.line && !keepScroll) {
        document.getElementById(`L${route.line}`)?.scrollIntoView({ block: 'center' });
        return;
      }
    }
  } catch (err) {
    setChrome('', null);
    $main.innerHTML = `<div class="head"><h1>Something went wrong</h1><p class="intro">${esc(err.message)}</p><p><a href="#/">Back to all specs</a></p></div>`;
  }
  window.scrollTo(0, keepScroll ? scroll : 0);
}

document.addEventListener('click', e => {
  const ref = e.target.closest('.t-ref');
  if (ref) { showCard(ref); return; }
  if (!e.target.closest('#card')) hideCard();
  const to = e.target.closest('[data-step-to]');
  if (to) { stepTo(Number(to.dataset.stepTo)); return; }
  if (e.target.closest('[data-example]') && lastSpec) { examples.delete(exampleKey(lastSpec)); paintSource(); return; }
  const run = e.target.closest('[data-check]');
  if (run) { run.disabled = true; check(run.dataset.check, 'POST'); return; }
  const cancel = e.target.closest('[data-cancel]');
  if (cancel) { cancel.disabled = true; check(cancel.dataset.cancel, 'DELETE'); return; }
  const sym = e.target.closest('[data-symbols]');
  if (sym) { prefs.symbols = sym.dataset.symbols === '1'; render({ keepScroll: true }); return; }
  const file = e.target.closest('[data-file]');
  if (file) { state.file = file.dataset.file; render({ keepScroll: true }); }
});

window.addEventListener('hashchange', () => { state.file = 'tla'; render(); });

document.addEventListener('change', e => {
  const select = e.target.closest('[data-model]');
  if (!select || !lastSpec) return;
  state.models.set(lastSpec.id, select.value);
  render({ keepScroll: true });
});

/* ---------- hover card: what a name means, where it is defined ---------- */

const KIND = {
  action: 'Action', invariant: 'Invariant', property: 'Temporal property', init: 'Initial state',
  next: 'Next-state relation', spec: 'Specification', definition: 'Definition', variable: 'Variable', constant: 'Constant',
};
const card = { el: document.createElement('div'), anchor: null, specId: null, showTimer: null, hideTimer: null };
card.el.id = 'card';
card.el.className = 'card';
card.el.setAttribute('role', 'tooltip');
card.el.hidden = true;
document.body.append(card.el);

// Where a name is used, the card shows its definition. Where it is declared, the definition is
// already on screen, so the card spells out what an action does instead.
function cardHTML(n, { declared = false } = {}) {
  const codes = names => `<code>${names.map(esc).join(', ')}</code>`;
  const facts = [];
  if (n.kind === 'variable') {
    if (n.type) facts.push(`<div><span class="label">Type</span>${tla(n.type, { refs: false })}</div>`);
    if (n.init) facts.push(`<div><span class="label">Starts</span>${tla(n.init, { refs: false })}</div>`);
  } else if (n.kind === 'constant') {
    facts.push(n.value != null ? `<div><span class="label">Model</span>${tla(`${n.name} = ${n.value}`, { refs: false })}</div>` : '<div class="muted">Not set by a model</div>');
  } else if (n.action) {
    const a = n.action;
    facts.push(`<div>${a.writes.length ? `Changes ${codes(a.writes)}` : 'Changes nothing'}${a.unchanged.length ? ` · keeps ${codes(a.unchanged)}` : ''}${a.guards.length ? '' : ' · always possible'}</div>`);
  } else if (n.property) {
    facts.push(`<div><span class="status ${n.property.status}">${STATUS[n.property.status]}</span></div>`);
  }
  if (n.usedIn.length) {
    const shown = n.usedIn.slice(0, 8);
    facts.push(`<div><span class="label">Used in</span>${codes(shown)}${n.usedIn.length > shown.length ? ` and ${n.usedIn.length - shown.length} more` : ''}</div>`);
  }
  const a = declared && n.action;
  const clauses = a ? `
    <div class="clause when"><span class="clause-label">When</span><ul>${a.guards.length ? a.guards.map(g => `<li>${tla(g.text, { refs: false })}</li>`).join('') : '<li class="muted">Always possible</li>'}</ul></div>
    <div class="clause then"><span class="clause-label">Then</span><ul>${a.effects.length ? a.effects.map(e => `<li>${tla(e.text, { refs: false })}</li>`).join('') : '<li class="muted">No updates</li>'}</ul></div>
    ${a.unchanged.length ? `<div class="clause keep"><span class="clause-label">Keeps</span><ul><li>${codes(a.unchanged)}</li></ul></div>` : ''}` : '';
  return `
    <div class="card-head">
      <span class="card-name">${esc(n.name)}${n.params ? `(${esc(n.params)})` : ''}</span>
      <span class="card-kind">${KIND[n.kind] || 'Definition'}</span>
      ${n.line && !declared ? `<a class="link" href="${specHref(card.specId, 'source', n.line)}">line ${n.line}</a>` : ''}
    </div>
    ${n.doc ? `<div class="card-doc">${paragraphs(n.doc)}</div>` : ''}
    ${facts.length ? `<div class="facts">${facts.join('')}</div>` : ''}
    ${clauses}
    ${n.text && !declared ? codeBlock(n.text, n.line, { symbols: prefs.symbols, refs: false }) : ''}`;
}

function showCard(ref) {
  clearTimeout(card.showTimer);
  clearTimeout(card.hideTimer);
  const n = names.get(ref.dataset.name);
  if (!n) return;
  card.anchor?.removeAttribute('aria-describedby');
  card.anchor = ref;
  ref.setAttribute('aria-describedby', 'card');
  card.el.innerHTML = cardHTML(n, { declared: 'declared' in ref.dataset });
  card.el.hidden = false;
  // Below the name if it fits, otherwise above, otherwise as much as the window allows.
  const r = ref.getBoundingClientRect();
  const w = card.el.offsetWidth, h = card.el.offsetHeight, gap = 6, margin = 8;
  let top = r.bottom + gap;
  if (top + h > innerHeight - margin) top = r.top - gap - h >= margin ? r.top - gap - h : Math.max(margin, innerHeight - margin - h);
  card.el.style.left = `${Math.max(margin, Math.min(r.left, innerWidth - w - margin)) + scrollX}px`;
  card.el.style.top = `${top + scrollY}px`;
}

function hideCard() {
  clearTimeout(card.showTimer);
  clearTimeout(card.hideTimer);
  card.el.hidden = true;
  card.anchor?.removeAttribute('aria-describedby');
  card.anchor = null;
}

const hideCardSoon = () => {
  clearTimeout(card.hideTimer);
  card.hideTimer = setTimeout(hideCard, 200);
};

document.addEventListener('mouseover', e => {
  const ref = e.target.closest('.t-ref');
  if (ref) {
    clearTimeout(card.hideTimer);
    if (ref !== card.anchor) {
      clearTimeout(card.showTimer);
      card.showTimer = setTimeout(() => showCard(ref), 150);
    }
  } else if (e.target.closest('#card')) {
    clearTimeout(card.hideTimer);
  } else {
    clearTimeout(card.showTimer);
    if (card.anchor) hideCardSoon();
  }
});
document.addEventListener('focusin', e => {
  const ref = e.target.closest?.('.t-ref');
  if (ref) showCard(ref);
  else if (card.anchor && !e.target.closest?.('#card')) hideCardSoon();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && card.anchor) hideCard(); });

// The server tells us when spec files change; re-render in place. A server started with --dev also
// asks for a full reload when the viewer's own files change, or when it comes back after a restart.
try {
  const events = new EventSource('/api/events');
  let dev = false, connected = false;
  events.onopen = () => {
    if (dev && connected) location.reload();
    connected = true;
  };
  events.onmessage = () => render({ keepScroll: true });
  events.addEventListener('hello', e => { dev = e.data === 'dev'; });
  events.addEventListener('reload', () => location.reload());
} catch { /* no live updates */ }

render();
