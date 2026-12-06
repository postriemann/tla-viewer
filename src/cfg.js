// Reads a TLC model configuration (.cfg) file.

import { lex, code } from '../public/lexer.js';

const SECTIONS = {
  SPECIFICATION: 'specification', INIT: 'init', NEXT: 'next',
  INVARIANT: 'invariants', INVARIANTS: 'invariants', PROPERTY: 'properties', PROPERTIES: 'properties',
  CONSTANT: 'constants', CONSTANTS: 'constants', CONSTRAINT: 'constraints', CONSTRAINTS: 'constraints',
  ACTION_CONSTRAINT: 'actionConstraints', ACTION_CONSTRAINTS: 'actionConstraints',
  SYMMETRY: 'symmetry', VIEW: 'view', CHECK_DEADLOCK: 'checkDeadlock', POSTCONDITION: 'postcondition', ALIAS: 'alias',
};
const LISTS = new Set(['invariants', 'properties', 'constraints', 'actionConstraints']);

export function parseCfg(src) {
  const toks = code(lex(src, { cfg: true }));
  const cfg = {
    specification: null, init: null, next: null, invariants: [], properties: [], constants: [],
    constraints: [], actionConstraints: [], symmetry: null, view: null, checkDeadlock: null, postcondition: null, alias: null,
  };
  let section = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'kw' && SECTIONS[t.t]) {
      section = SECTIONS[t.t];
      continue;
    }
    if (!section) continue;
    if (section === 'constants') {
      if (t.k !== 'id' || !['=', '<-'].includes(toks[i + 1]?.t)) continue;
      let j = i + 2, depth = 0;
      for (; j < toks.length; j++) {
        const u = toks[j];
        if (['{', '(', '[', '<<'].includes(u.t)) depth++;
        else if (['}', ')', ']', '>>'].includes(u.t)) depth--;
        else if (depth === 0 && ((u.k === 'id' && ['=', '<-'].includes(toks[j + 1]?.t)) || (u.k === 'kw' && SECTIONS[u.t]))) break;
      }
      const value = toks.slice(i + 2, j);
      cfg.constants.push({
        name: t.t, kind: toks[i + 1].t,
        value: value.length ? src.slice(value[0].pos, value[value.length - 1].pos + value[value.length - 1].t.length) : '',
      });
      i = j - 1;
    } else if (LISTS.has(section)) {
      if (t.k === 'id') cfg[section].push(t.t);
    } else if (section === 'checkDeadlock') {
      cfg.checkDeadlock = t.t === 'TRUE';
    } else if (t.k === 'id' && cfg[section] === null) {
      cfg[section] = t.t;
    }
  }
  return cfg;
}
