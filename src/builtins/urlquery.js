// L071-urlquery: urlquery.encode, .decode, .encode_object, .decode_object (Go's net/url). Its row is in
// DESIGN.md "Leaves".
//
// Matches OPA v1.23.0 (v1/topdown/encoding.go over Go's net/url):
// - encode is url.QueryEscape over the string's UTF-8 bytes (a lone surrogate as U+FFFD): [A-Za-z0-9-_.~]
//   stand, a space becomes '+', every other byte %XX in uppercase hex.
// - decode is url.QueryUnescape: '+' becomes a space, %XX a byte; the bytes read back as UTF-8 the way Go
//   ranges over a string, one U+FFFD per byte of an invalid sequence. A bad escape fails with Go's
//   `invalid URL escape ` and the offending three bytes in strconv.Quote form.
// - encode_object stringifies the object's keys (a string key as itself, any other key as its compact JSON
//   text the way Go's encoding/json writes it, HTML-unsafe characters escaped), a later key in compare
//   order replacing an earlier key that stringifies the same, then validates the surviving values: a
//   string, an array of strings or a set of strings, anything else the operand error below. The pairs are
//   written in key order, key and value QueryEscaped, joined by '&' (url.Values.Encode).
// - decode_object is url.ParseQuery: parts split on '&', empty parts skipped, a part holding ';' the
//   semicolon error (which replaces any escape error), key and value QueryUnescaped around the first '='
//   (a missing '=' an empty value); the first escape error stands. Values gather per key in order.

import { builtinError, operandError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { arrayOf, compareStrings, isArray, isObject, isSet, isString, objectOf } from '../core/value.js';

const HEX = '0123456789ABCDEF';
const REPLACEMENT = '�';
const PRINTABLE = /^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u;
const SHORT_ESCAPES = { 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r' };

/** The UTF-8 bytes of `s`; a lone surrogate reads as U+FFFD. */
function utf8Bytes(s) {
  const out = [];
  for (const ch of s) {
    let cp = ch.codePointAt(0);
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return out;
}

/** The second byte's accept range of the sequence `b0` opens, as [lo, hi], or null when it opens none. */
function secondRange(b0) {
  if (b0 >= 0xc2 && b0 <= 0xdf) return [0x80, 0xbf];
  if (b0 === 0xe0) return [0xa0, 0xbf];
  if (b0 >= 0xe1 && b0 <= 0xec) return [0x80, 0xbf];
  if (b0 === 0xed) return [0x80, 0x9f];
  if (b0 === 0xee || b0 === 0xef) return [0x80, 0xbf];
  if (b0 === 0xf0) return [0x90, 0xbf];
  if (b0 >= 0xf1 && b0 <= 0xf3) return [0x80, 0xbf];
  if (b0 === 0xf4) return [0x80, 0x8f];
  return null;
}

/** Go's utf8.DecodeRune at `i`: [codePoint, length], or null for an invalid or truncated sequence. */
function decodeRune(bytes, i) {
  const b0 = bytes[i];
  if (b0 < 0x80) return [b0, 1];
  const range = secondRange(b0);
  if (range === null) return null;
  const len = b0 < 0xe0 ? 2 : b0 < 0xf0 ? 3 : 4;
  if (i + len > bytes.length) return null;
  const b1 = bytes[i + 1];
  if (b1 < range[0] || b1 > range[1]) return null;
  for (let k = 2; k < len; k += 1) {
    if (bytes[i + k] < 0x80 || bytes[i + k] > 0xbf) return null;
  }
  let cp = b0 & (0x7f >> len);
  for (let k = 1; k < len; k += 1) cp = (cp << 6) | (bytes[i + k] & 0x3f);
  return [cp, len];
}

/** The string of `bytes` read as UTF-8 the way Go ranges over it: one U+FFFD per invalid byte. */
function bytesToString(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const r = decodeRune(bytes, i);
    if (r === null) {
      out += REPLACEMENT;
      i += 1;
    } else {
      out += String.fromCodePoint(r[0]);
      i += r[1];
    }
  }
  return out;
}

/** One rune in Go's strconv.Quote form (the rune itself when printable). */
function quoteRune(cp) {
  if (cp === 0x22) return '\\"';
  if (cp === 0x5c) return '\\\\';
  if (SHORT_ESCAPES[cp] !== undefined) return SHORT_ESCAPES[cp];
  if (cp >= 0x20 && cp < 0x7f) return String.fromCharCode(cp);
  if (cp < 0x80) return `\\x${cp.toString(16).padStart(2, '0')}`;
  const ch = String.fromCodePoint(cp);
  if (PRINTABLE.test(ch)) return ch;
  return cp > 0xffff ? `\\U${cp.toString(16).padStart(8, '0')}` : `\\u${cp.toString(16).padStart(4, '0')}`;
}

/** Go's strconv.Quote of the string whose bytes are `bytes` (an invalid byte as \xNN). */
function quoteBytes(bytes) {
  let out = '"';
  let i = 0;
  while (i < bytes.length) {
    const r = decodeRune(bytes, i);
    if (r === null) {
      out += `\\x${bytes[i].toString(16).padStart(2, '0')}`;
      i += 1;
    } else {
      out += quoteRune(r[0]);
      i += r[1];
    }
  }
  return `${out}"`;
}

/** Whether QueryEscape leaves byte `b` standing. */
function unreserved(b) {
  return (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39)
    || b === 0x2d || b === 0x5f || b === 0x2e || b === 0x7e;
}

/** Go's url.QueryEscape of `s`. */
function queryEscape(s) {
  let out = '';
  for (const b of utf8Bytes(s)) {
    if (unreserved(b)) out += String.fromCharCode(b);
    else if (b === 0x20) out += '+';
    else out += `%${HEX[b >> 4]}${HEX[b & 0x0f]}`;
  }
  return out;
}

/** A byte's hex value, or -1. */
function hexValue(b) {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x61 && b <= 0x66) return b - 0x57;
  if (b >= 0x41 && b <= 0x46) return b - 0x37;
  return -1;
}

/**
 * Go's url.QueryUnescape of `s`: {text} on success, or {escape} with the quoted offending bytes
 * (from '%' up to three bytes) of the first bad escape.
 */
function queryUnescape(s) {
  const bytes = utf8Bytes(s);
  const out = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0x2b) {
      out.push(0x20);
      continue;
    }
    if (b !== 0x25) {
      out.push(b);
      continue;
    }
    const hi = i + 1 < bytes.length ? hexValue(bytes[i + 1]) : -1;
    const lo = i + 2 < bytes.length ? hexValue(bytes[i + 2]) : -1;
    if (hi < 0 || lo < 0) return { escape: quoteBytes(bytes.slice(i, i + 3)) };
    out.push(hi * 16 + lo);
    i += 2;
  }
  return { text: bytesToString(out) };
}

/** One character in Go's encoding/json string form (HTML-safe set), or null to write it raw. */
function jsonEscape(cp) {
  if (cp === 0x22) return '\\"';
  if (cp === 0x5c) return '\\\\';
  if (cp === 0x0a) return '\\n';
  if (cp === 0x0d) return '\\r';
  if (cp === 0x09) return '\\t';
  if (cp < 0x20 || cp === 0x3c || cp === 0x3e || cp === 0x26 || cp === 0x2028 || cp === 0x2029) {
    return `\\u${cp.toString(16).padStart(4, '0')}`;
  }
  return null;
}

/** `s` as a Go encoding/json string literal (a lone surrogate as U+FFFD). */
function jsonQuote(s) {
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xd800 && cp <= 0xdfff) out += REPLACEMENT;
    else out += jsonEscape(cp) ?? ch;
  }
  return `${out}"`;
}

/** The compact JSON text Go's encoding/json writes for `v` (object keys stringified, later winning). */
function marshalJSON(v) {
  if (isString(v)) return jsonQuote(v);
  if (isArray(v)) return `[${v.map(marshalJSON).join(',')}]`;
  if (isSet(v)) return `[${v.values().map(marshalJSON).join(',')}]`;
  if (isObject(v)) {
    const named = new Map();
    for (const [k, x] of v.entries()) named.set(isString(k) ? k : marshalJSON(k), x);
    const keys = [...named.keys()].sort(compareStrings);
    return `{${keys.map((k) => `${jsonQuote(k)}:${marshalJSON(named.get(k))}`).join(',')}}`;
  }
  if (v === null || v === true || v === false) return String(v);
  return v.text;
}

/** The strings a surviving encode_object value contributes, or the values operand error. */
function valueStrings(v) {
  if (isString(v)) return [v];
  const items = isArray(v) ? v : isSet(v) ? v.values() : null;
  if (items === null || !items.every(isString)) {
    throw operandError('urlquery.encode_object', 1, 'values must be string, array[string], or set[string]');
  }
  return items;
}

function urlEncode([raw]) {
  return queryEscape(operandOf('urlquery.encode', 1, raw, 'string'));
}

function urlDecode([raw]) {
  const r = queryUnescape(operandOf('urlquery.decode', 1, raw, 'string'));
  if (r.escape !== undefined) throw builtinError('urlquery.decode', `invalid URL escape ${r.escape}`);
  return r.text;
}

function urlEncodeObject([raw]) {
  const obj = operandOf('urlquery.encode_object', 1, raw, 'object');
  const named = new Map();
  for (const [k, v] of obj.entries()) named.set(isString(k) ? k : marshalJSON(k), v);
  const keys = [...named.keys()].sort(compareStrings);
  const pairs = [];
  for (const k of keys) {
    for (const v of valueStrings(named.get(k))) pairs.push(`${queryEscape(k)}=${queryEscape(v)}`);
  }
  return pairs.join('&');
}

/** One ParseQuery part into `gathered`: the escape error it met, or null. */
function gatherPart(part, gathered) {
  const eq = part.indexOf('=');
  const rawKey = eq < 0 ? part : part.slice(0, eq);
  const rawValue = eq < 0 ? '' : part.slice(eq + 1);
  const key = queryUnescape(rawKey);
  if (key.escape !== undefined) return `invalid URL escape ${key.escape}`;
  const value = queryUnescape(rawValue);
  if (value.escape !== undefined) return `invalid URL escape ${value.escape}`;
  const list = gathered.get(key.text);
  if (list === undefined) gathered.set(key.text, [value.text]);
  else list.push(value.text);
  return null;
}

function urlDecodeObject([raw]) {
  const s = operandOf('urlquery.decode_object', 1, raw, 'string');
  const gathered = new Map();
  let failure = null;
  for (const part of s.split('&')) {
    if (part.includes(';')) {
      failure = 'invalid semicolon separator in query';
      continue;
    }
    if (part === '') continue;
    const met = gatherPart(part, gathered);
    if (met !== null && failure === null) failure = met;
  }
  if (failure !== null) throw builtinError('urlquery.decode_object', failure);
  return objectOf([...gathered].map(([k, vs]) => [k, arrayOf(vs)]));
}

defineBuiltin('urlquery.encode', { fn: urlEncode });
defineBuiltin('urlquery.decode', { fn: urlDecode });
defineBuiltin('urlquery.encode_object', { fn: urlEncodeObject });
defineBuiltin('urlquery.decode_object', { fn: urlDecodeObject });
