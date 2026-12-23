// L079-glob: glob.match and glob.quote_meta (DESIGN.md "Leaves"). OPA's glob.match compiles the pattern
// with gobwas/glob and answers whether the string matches in full. Delimiters are single runes: `*` spans
// any run of non-delimiter runes, `**` any run at all, `?` one non-delimiter rune, and a bracket class
// one rune it names (delimiters included). Braces alternate, a backslash quotes the next rune, and a
// class is a list of runes or one lo-hi range when its second rune is `-`. A bad pattern is gobwas's
// `glob: syntax error at <byte>: <message>`, the byte just past the offending rune (the pattern's byte
// length at the end of input), riding out as eval_builtin_error. glob.quote_meta escapes `* ? [ ] { } \``.

import { builtinError, operandElementError, operandError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { typeName } from '../core/value.js';

const NAME = 'glob.match';

function syntaxError(pos, message) {
  return builtinError(NAME, `glob: syntax error at ${pos}: ${message}`);
}

function byteLength(cp) {
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  return cp < 0x10000 ? 3 : 4;
}

// A cursor over the pattern's code points, remembering each one's UTF-8 byte offset for error positions.
class Cursor {
  constructor(pattern) {
    this.runes = [...pattern].map((r) => r.codePointAt(0));
    this.offsets = [];
    let at = 0;
    for (const cp of this.runes) {
      this.offsets.push(at);
      at += byteLength(cp);
    }
    this.total = at;
    this.i = 0;
  }

  get done() { return this.i >= this.runes.length; }
  peek() { return this.runes[this.i]; }
  next() { return this.runes[this.i++]; }

  // The byte offset just past rune `index` (the pattern's byte length when `index` is past the end).
  past(index) {
    return index >= this.runes.length ? this.total : this.offsets[index] + byteLength(this.runes[index]);
  }

  endError(message) { return syntaxError(this.total, message); }
}

const STAR = 0x2a, QUESTION = 0x3f, OPEN_BRACKET = 0x5b, CLOSE_BRACKET = 0x5d, OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d, COMMA = 0x2c, BACKSLASH = 0x5c, DASH = 0x2d, BANG = 0x21;

// One bracket class. The second rune decides the shape: `-` makes a single lo-hi range (the hi rune is
// raw, so a `]` there is the hi rune and the class then runs out of input), anything else a list of
// runes in which a backslash quotes the next rune.
function parseClass(cur) {
  cur.next(); // '['
  let negated = false;
  if (cur.peek() === BANG) {
    negated = true;
    cur.next();
  }
  if (cur.done) throw cur.endError('unexpected end of input');
  const loIndex = cur.i;
  const lo = cur.peek();
  if (lo === CLOSE_BRACKET) throw syntaxError(cur.past(loIndex), 'could not parse range');
  cur.next();
  if (cur.done) throw cur.endError('unexpected end of input');
  if (cur.peek() === DASH) return parseRange(cur, lo, negated);
  return parseList(cur, loIndex, negated);
}

function parseRange(cur, lo, negated) {
  cur.next(); // '-'
  if (cur.done) throw cur.endError('unexpected end of input');
  const hi = cur.next();
  if (cur.done) throw cur.endError('unexpected end of input');
  const closeIndex = cur.i;
  if (cur.next() !== CLOSE_BRACKET) throw syntaxError(cur.past(closeIndex), 'expected close range character');
  if (hi < lo) throw syntaxError(cur.past(closeIndex), 'range hi character is less than lo');
  return { kind: 'class', negated, singles: null, lo, hi };
}

function parseList(cur, startIndex, negated) {
  const singles = new Set();
  cur.i = startIndex;
  for (;;) {
    if (cur.done) throw cur.endError('unexpected end of input');
    const cp = cur.next();
    if (cp === CLOSE_BRACKET) break;
    if (cp === BACKSLASH) {
      if (cur.done) throw cur.endError('unexpected end of input');
      singles.add(cur.next());
    } else {
      singles.add(cp);
    }
  }
  return { kind: 'class', negated, singles, lo: 0, hi: -1 };
}

// A run of terms. Inside braces a comma or a closing brace ends the run; outside they are plain text.
function parseSeq(cur, inBraces) {
  const items = [];
  let text = [];
  const flush = () => {
    if (text.length > 0) items.push({ kind: 'text', runes: text });
    text = [];
  };
  while (!cur.done) {
    const cp = cur.peek();
    if (inBraces && (cp === COMMA || cp === CLOSE_BRACE)) break;
    if (cp === STAR) {
      flush();
      items.push(parseStars(cur));
    } else if (cp === QUESTION) {
      flush();
      cur.next();
      items.push({ kind: 'single' });
    } else if (cp === OPEN_BRACKET) {

      flush();
      items.push(parseClass(cur));
    } else if (cp === OPEN_BRACE) {
      flush();
      items.push(parseBraces(cur));
    } else if (cp === BACKSLASH) {
      cur.next();
      if (cur.done) throw cur.endError('trailing backslash');
      text.push(cur.next());
    } else {
      text.push(cur.next());
    }
  }
  flush();
  return { kind: 'seq', items };
}

// Two or more stars in a row span delimiters too; a lone star does not.
function parseStars(cur) {
  let count = 0;
  while (cur.peek() === STAR) { cur.next(); count++; }
  return { kind: count >= 2 ? 'super' : 'any' };
}

function parseBraces(cur) {
  cur.next(); // '{'
  const options = [];
  for (;;) {
    options.push(parseSeq(cur, true));
    if (cur.done) throw cur.endError('unclosed `{`');
    if (cur.next() === CLOSE_BRACE) break;
  }
  return { kind: 'alt', options };
}

function parsePattern(pattern) {
  return parseSeq(new Cursor(pattern), false);
}

// The matcher is a small NFA built from the pattern tree: each state carries epsilon moves and
// rune tests, and a run of input runes steps the whole live set at once.
function buildNfa(root, delimiters) {
  const states = [];
  const make = () => { states.push({ eps: [], moves: [] }); return states.length - 1; };
  const link = (from, to) => states[from].eps.push(to);
  const step = (from, test, to) => states[from].moves.push({ test, to });

  function build(node) {
    if (node.kind === 'seq') return buildSeq(node);
    if (node.kind === 'alt') return buildAlt(node);
    if (node.kind === 'text') return buildText(node);
    if (node.kind === 'any' || node.kind === 'super') return buildStar(node);
    const start = make();
    const end = make();
    step(start, testOf(node, delimiters), end);
    return [start, end];
  }

  function buildSeq(node) {
    const start = make();
    let tail = start;
    for (const item of node.items) {
      const [s, e] = build(item);
      link(tail, s);
      tail = e;
    }
    const end = make();
    link(tail, end);
    return [start, end];
  }

  function buildAlt(node) {
    const start = make();
    const end = make();
    for (const option of node.options) {
      const [s, e] = build(option);
      link(start, s);
      link(e, end);
    }
    return [start, end];
  }

  function buildText(node) {
    const start = make();
    let tail = start;
    for (const cp of node.runes) {
      const next = make();
      step(tail, (x) => x === cp, next);
      tail = next;
    }
    const end = make();
    link(tail, end);
    return [start, end];
  }


  function buildStar(node) {
    const start = make();
    const end = make();
    link(start, end);
    step(start, testOf(node, delimiters), start);
    return [start, end];
  }

  const [start, end] = build(root);
  return { states, start, end };
}

function testOf(node, delimiters) {
  if (node.kind === 'super') return () => true;
  if (node.kind === 'any' || node.kind === 'single') return (cp) => !delimiters.has(cp);
  return (cp) => classMatches(node, cp);
}

function classMatches(node, cp) {
  const inside = node.singles === null ? cp >= node.lo && cp <= node.hi : node.singles.has(cp);
  return node.negated ? !inside : inside;
}

function runNfa(nfa, input) {
  const close = (set) => {
    const stack = [...set];
    while (stack.length > 0) {
      for (const t of nfa.states[stack.pop()].eps) {
        if (!set.has(t)) { set.add(t); stack.push(t); }
      }
    }
    return set;
  };
  let live = close(new Set([nfa.start]));
  for (const r of input) {
    const cp = r.codePointAt(0);
    const next = new Set();
    for (const s of live) {
      for (const move of nfa.states[s].moves) {
        if (move.test(cp)) next.add(move.to);
      }
    }
    live = close(next);
    if (live.size === 0) return false;
  }
  return live.has(nfa.end);
}

// Operand 2 in OPA's words: null means no delimiters and an empty array the default `.`; every
// element must be a string of exactly one rune, checked element by element.
function delimitersOf(value) {
  operandOf(NAME, 2, value, 'array', 'null');
  const delimiters = new Set();
  if (value === null) return delimiters;
  if (value.length === 0) delimiters.add(0x2e);
  for (const item of value) {
    if (typeName(item) !== 'string') throw operandElementError(NAME, 2, value, item, 'string');
    const runes = [...item];
    if (runes.length !== 1) throw operandError(NAME, 2, 'must be array of runes but got array containing string');
    delimiters.add(runes[0].codePointAt(0));
  }
  return delimiters;
}

function globMatch([pattern, delimiters, match]) {
  operandOf(NAME, 1, pattern, 'string');
  const delims = delimitersOf(delimiters);
  operandOf(NAME, 3, match, 'string');
  const tree = parsePattern(pattern);
  return runNfa(buildNfa(tree, delims), match);
}

const META = new Set([STAR, QUESTION, OPEN_BRACKET, CLOSE_BRACKET, OPEN_BRACE, CLOSE_BRACE, BACKSLASH]);

function quoteMeta([pattern]) {
  operandOf('glob.quote_meta', 1, pattern, 'string');
  let out = '';
  for (const r of pattern) out += (META.has(r.codePointAt(0)) ? '\\' : '') + r;
  return out;
}

defineBuiltin('glob.match', { fn: globMatch });
defineBuiltin('glob.quote_meta', { fn: quoteMeta });
