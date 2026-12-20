// L066-json-marshal-options: json.marshal_with_options: prefix, indent, pretty. Its row is in DESIGN.md
// "Leaves".
//
// json.marshal_with_options(x, opts) writes x as json.marshal does (L065: Go's encoding/json, compact, a
// number as its own text, a set as an array in compare order, object keys turned into strings and sorted as
// strings), unless the options ask for Go's MarshalIndent form: each member or element on its own line,
// lines after the first opening with the prefix and one indent per nesting level, an object's colon followed
// by a space, and empty arrays and objects staying `[]` and `{}`. The first line opens with the prefix too,
// so a scalar or an empty collection under a prefix is the prefix and then its compact text.
//
// The options object may hold "prefix" and "indent" (strings) and "pretty" (a boolean). Pretty printing is
// on when "pretty" is true, and also when "pretty" is absent but "prefix" or "indent" is present, even as
// the empty string; "pretty": false turns it off whatever else is present. The indent defaults to a tab and
// the prefix to nothing, so {"pretty": true} indents with tabs and {"prefix": "P"} does too.
//
// The options are read in compare order of their keys, and the first fault in that order is the error: a
// non-object options operand is `operand 2 must be object but got <type>`; a key that is not a string is
// `operand 2 failed to stringify key <key> at index <i>: operand <i> must be string but got <type>`, with
// the key in its Rego text; a "prefix" or "indent" that is not a string is `operand 2 key "<key>" failed
// cast to string: operand <i> must be string but got <type>`; a "pretty" that is not a boolean is
// `operand 2 key "pretty" failed cast to bool`; any other string key is `operand 2 object contained unknown
// key "<key>"`, the key Go-quoted. Every error is eval_type_error. The value operand itself never faults:
// every Rego value marshals.

import { InternalError } from '../core/errors.js';
import { operandError, operandTypeError } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { quote, textOf } from '../core/text.js';
import { compareStrings, isArray, isBoolean, isNumber, isObject, isSet, isString, typeName } from '../core/value.js';

const HEX = '0123456789abcdef';
const SHORT_ESCAPES = new Map([
  [0x08, '\\b'], [0x09, '\\t'], [0x0a, '\\n'], [0x0c, '\\f'], [0x0d, '\\r'],
  [0x22, '\\"'], [0x5c, '\\\\'],
]);

// The \u00xx form of a code point below U+10000, as Go writes it (lowercase hex, four digits).
function unicodeEscape(cp) {
  return '\\u' + HEX[(cp >> 12) & 0xf] + HEX[(cp >> 8) & 0xf] + HEX[(cp >> 4) & 0xf] + HEX[cp & 0xf];
}

// One code point of a string's JSON text: its escape where Go's encoding/json escapes it (the short
// escapes, every other control below U+0020, and <, >, &, U+2028, U+2029 as \u00xx), itself where Go
// leaves it. A lone surrogate becomes U+FFFD, as Go replaces an invalid UTF-8 byte.
function escaped(cp, ch) {
  const short = SHORT_ESCAPES.get(cp);
  if (short !== undefined) return short;
  if (cp < 0x20 || cp === 0x3c || cp === 0x3e || cp === 0x26 || cp === 0x2028 || cp === 0x2029) {
    return unicodeEscape(cp);
  }
  if (cp >= 0xd800 && cp <= 0xdfff) return '\ufffd';
  return ch;
}

// The JSON text of a string, quotes included, Go's encoding/json escaping.
function encodeString(s) {
  const parts = ['"'];
  for (const ch of s) parts.push(escaped(ch.codePointAt(0), ch));
  parts.push('"');
  return parts.join('');
}

// The compact JSON text of a scalar: null and the booleans as their words, a number as its own text,
// a string Go-escaped.
function scalarText(value) {
  if (value === null) return 'null';
  if (isBoolean(value)) return value ? 'true' : 'false';
  if (isNumber(value)) return value.text;
  return encodeString(value);
}

const NAME = 'json.marshal_with_options';
const COMPACT = { pretty: false, prefix: '', indent: '' };

// The string a "prefix" or "indent" value must be, at key position `i` in compare order.
function castString(key, i, value) {
  if (!isString(value)) {
    throw operandError(NAME, 2, `key ${quote(key)} failed cast to string: operand ${i} must be string but got ${typeName(value)}`);
  }
  return value;
}

// The options of `opts`: whether to pretty-print, and the prefix and indent to print with. The keys are
// read in compare order (RegoObject.entries()), each checked as it is met, so the first fault in that order
// is the one reported.
function readOptions(opts) {
  if (!isObject(opts)) throw operandTypeError(NAME, 2, opts, 'object');
  let prefix = '';
  let indent = '\t';
  let pretty = null;
  let hasPrefix = false;
  let hasIndent = false;
  const entries = opts.entries();
  for (let i = 0; i < entries.length; i += 1) {
    const [key, value] = entries[i];
    if (!isString(key)) {
      throw operandError(NAME, 2, `failed to stringify key ${textOf(key)} at index ${i}: operand ${i} must be string but got ${typeName(key)}`);
    }
    if (key === 'indent') {
      indent = castString(key, i, value);
      hasIndent = true;
    } else if (key === 'prefix') {
      prefix = castString(key, i, value);
      hasPrefix = true;
    } else if (key === 'pretty') {
      if (!isBoolean(value)) throw operandError(NAME, 2, `key ${quote(key)} failed cast to bool`);
      pretty = value;
    } else {
      throw operandError(NAME, 2, `object contained unknown key ${quote(key)}`);
    }
  }
  return { pretty: pretty === null ? hasPrefix || hasIndent : pretty, prefix, indent };
}

// The string an object key becomes: a string key itself, any other key its own compact marshaled text.
function keyText(key) {
  return isString(key) ? key : encode(key, COMPACT);
}

// The members of `obj` as [key string, value] pairs: keys turned into strings (the later of two keys that
// turn into one string, in compare order, stands), the strings sorted in code point order as Go sorts map
// keys.
function membersOf(obj) {
  const members = new Map();
  for (const [key, value] of obj.entries()) members.set(keyText(key), value);
  return [...members.keys()].sort(compareStrings).map((key) => [key, members.get(key)]);
}

// Pushes a non-empty collection's pieces onto the stack so they pop in written order: the opening bracket,
// each entry's head text (a member's `"key":` or `"key": `, an element's nothing) and value, and the
// closing bracket. Pretty, every entry stands on its own line opening with the prefix and one more indent
// than the collection's own depth, and the closing bracket on a line at the collection's depth; compact,
// entries are separated by a comma alone.
function pushCollection(stack, entries, depth, opts, open, close) {
  if (!opts.pretty) {
    stack.push(close);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      stack.push({ v: entries[i].v, depth: depth + 1 });
      stack.push((i > 0 ? ',' : '') + entries[i].head);
    }
    stack.push(open);
    return;
  }
  const inner = opts.prefix + opts.indent.repeat(depth + 1);
  stack.push('\n' + opts.prefix + opts.indent.repeat(depth) + close);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    stack.push({ v: entries[i].v, depth: depth + 1 });
    stack.push((i > 0 ? ',' : '') + '\n' + inner + entries[i].head);
  }
  stack.push(open);
}

// Pushes `value`'s pieces onto the stack: a scalar as its compact text, a sequence (an array's elements,
// or a set's in compare order) or an object's members as a collection, an empty one as `[]` or `{}`.
function pushValue(stack, value, depth, opts) {
  if (isArray(value) || isSet(value)) {
    const items = isArray(value) ? value : value.values();
    if (items.length === 0) {
      stack.push('[]');
      return;
    }
    pushCollection(stack, items.map((v) => ({ head: '', v })), depth, opts, '[', ']');
    return;
  }
  if (isObject(value)) {
    const members = membersOf(value);
    if (members.length === 0) {
      stack.push('{}');
      return;
    }
    const colon = opts.pretty ? ': ' : ':';
    pushCollection(stack, members.map(([key, v]) => ({ head: encodeString(key) + colon, v })), depth, opts, '{', '}');
    return;
  }
  if (value === null || isBoolean(value) || isString(value) || isNumber(value)) {
    stack.push(scalarText(value));
    return;
  }
  throw new InternalError(`json.marshal_with_options of a non-value: ${String(value)}`);
}

// The JSON text of `root` under `opts`, built with an explicit stack rather than recursion so a value
// nested thousands of levels deep does not run out of call stack. Pretty, the first line opens with the
// prefix, as Go's MarshalIndent writes it before the value itself.
function encode(root, opts) {
  const parts = opts.pretty ? [opts.prefix] : [];
  const stack = [{ v: root, depth: 0 }];
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item === 'string') parts.push(item);
    else pushValue(stack, item.v, item.depth, opts);
  }
  return parts.join('');
}

/** The JSON text json.marshal_with_options writes for `value` under the options object `opts`. */
export function marshalWithOptions(value, opts) {
  return encode(value, readOptions(opts));
}

defineBuiltin('json.marshal_with_options', { fn: ([x, opts]) => marshalWithOptions(x, opts) });
