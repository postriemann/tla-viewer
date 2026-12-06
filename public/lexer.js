// Tokenizer for TLA+ modules, TLC config files and TLC values.
// Shared by the server (analysis) and the browser (rendering), so it has no dependencies.

export const SYMBOLS = {
  '==': '≜', '/\\': '∧', '\\/': '∨', '\\land': '∧', '\\lor': '∨', '~': '¬', '\\lnot': '¬', '\\neg': '¬',
  '=>': '⇒', '<=>': '⇔', '\\equiv': '≡', '\\in': '∈', '\\notin': '∉', '\\A': '∀', '\\E': '∃',
  '\\AA': '∀∀', '\\EE': '∃∃', '\\cup': '∪', '\\union': '∪', '\\cap': '∩', '\\intersect': '∩',
  '\\subseteq': '⊆', '\\subset': '⊂', '\\supseteq': '⊇', '\\supset': '⊃', '\\setminus': '∖',
  '|->': '↦', '->': '→', '<-': '←', '~>': '↝', '-+->': '⇸', '[]': '□', '<>': '◇', '<<': '⟨', '>>': '⟩',
  '>>_': '⟩_', '#': '≠', '/=': '≠', '<=': '≤', '=<': '≤', '>=': '≥', '\\leq': '≤', '\\geq': '≥',
  '\\X': '×', '\\times': '×', '\\o': '∘', '\\circ': '∘', '\\div': '÷', '\\cdot': '·',
  '\\prec': '≺', '\\succ': '≻', '\\preceq': '⪯', '\\succeq': '⪰', '\\sqsubseteq': '⊑', '\\sqsupseteq': '⊒',
};

export const KEYWORDS = new Set([
  'ASSUME', 'ASSUMPTION', 'AXIOM', 'BOOLEAN', 'CASE', 'CHOOSE', 'CONSTANT', 'CONSTANTS', 'DOMAIN', 'ELSE',
  'ENABLED', 'EXCEPT', 'EXTENDS', 'FALSE', 'IF', 'IN', 'INSTANCE', 'LET', 'LOCAL', 'MODULE', 'OTHER',
  'STRING', 'SUBSET', 'THEN', 'THEOREM', 'TRUE', 'UNCHANGED', 'UNION', 'VARIABLE', 'VARIABLES', 'WITH',
  'LEMMA', 'PROPOSITION', 'COROLLARY', 'PROOF', 'BY', 'OBVIOUS', 'OMITTED', 'QED', 'DEF', 'DEFS', 'USE',
  'HIDE', 'HAVE', 'TAKE', 'WITNESS', 'PICK', 'SUFFICES', 'NEW', 'STATE', 'ACTION', 'TEMPORAL', 'RECURSIVE',
  'LAMBDA',
]);

export const CFG_KEYWORDS = new Set([
  'SPECIFICATION', 'INIT', 'NEXT', 'INVARIANT', 'INVARIANTS', 'PROPERTY', 'PROPERTIES', 'CONSTANT',
  'CONSTANTS', 'CONSTRAINT', 'CONSTRAINTS', 'ACTION_CONSTRAINT', 'ACTION_CONSTRAINTS', 'SYMMETRY', 'VIEW',
  'CHECK_DEADLOCK', 'POSTCONDITION', 'ALIAS', 'TRUE', 'FALSE',
]);

// Longest first, so that e.g. "<=>" wins over "<=".
const OPERATORS = [
  '-+->', '<=>', '|->', '...', '>>_', '==', '/\\', '\\/', '=>', '~>', '->', '<-', '[]', '<>', '<<', '>>',
  ']_', '::', ':=', ':>', '@@', '..', '/=', '<=', '=<', '>=', '~',
];

// Every character of the input ends up in exactly one token, so tokens can be joined back into the source.
// Token kinds: id, kw, num, str, op, prime, punct, rule (---- or ====), com (comment), ws (whitespace).
export function lex(src, { cfg = false } = {}) {
  const tokens = [];
  let i = 0, line = 1, col = 1;
  const push = (k, t) => {
    tokens.push({ k, t, line, col, pos: i });
    for (const ch of t) {
      if (ch === '\n') { line++; col = 1; } else col++;
    }
    i += t.length;
  };
  while (i < src.length) {
    const c = src[i];
    if (src.startsWith('(*', i)) {
      let j = i + 2, depth = 1;
      while (j < src.length && depth > 0) {
        if (src.startsWith('(*', j)) { depth++; j += 2; } else if (src.startsWith('*)', j)) { depth--; j += 2; } else j++;
      }
      push('com', src.slice(i, j));
    } else if (src.startsWith('\\*', i)) {
      const j = src.indexOf('\n', i);
      push('com', src.slice(i, j < 0 ? src.length : j));
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"' && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      push('str', src.slice(i, Math.min(j + 1, src.length)));
    } else if (/\s/.test(c)) {
      push('ws', /^\s+/.exec(src.slice(i, i + 4096))[0]);
    } else if (/[A-Za-z0-9_]/.test(c)) {
      const word = /^[A-Za-z0-9_]+/.exec(src.slice(i, i + 256))[0];
      const fair = /^(WF|SF)_(\w+)$/.exec(word);
      if (/^\d+$/.test(word)) push('num', word);
      else if (fair) { push('kw', fair[1] + '_'); push('id', fair[2]); }
      else push(KEYWORDS.has(word) || (cfg && CFG_KEYWORDS.has(word)) ? 'kw' : 'id', word);
    } else if ((c === '-' || c === '=') && /^(-{4,}|={4,})/.test(src.slice(i, i + 4))) {
      push('rule', /^(-+|=+)/.exec(src.slice(i, i + 4096))[0]);
    } else if (c === '\\' && /[A-Za-z]/.test(src[i + 1] || '')) {
      push('op', /^\\[A-Za-z]+/.exec(src.slice(i, i + 64))[0]);
    } else if (c === "'") {
      push('prime', "'");
    } else {
      const op = OPERATORS.find(o => src.startsWith(o, i));
      push(op ? 'op' : 'punct', op || c);
    }
  }
  return tokens;
}

// Tokens that carry meaning: no whitespace, no comments.
export const code = tokens => tokens.filter(t => t.k !== 'ws' && t.k !== 'com');
