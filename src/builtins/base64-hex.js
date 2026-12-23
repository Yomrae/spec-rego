// L070-base64-hex: base64.encode, .decode, .is_valid, base64url.encode, .encode_no_pad, .decode, hex.encode, .decode
// (UTF-8 bytes in strings). Its row is in DESIGN.md "Leaves".
//
// Matches OPA v1.23.0 (v1/topdown/encoding.go over Go's encoding/base64 and encoding/hex):
// encoding reads the string's UTF-8 bytes (a lone surrogate as U+FFFD); decoding reads bytes
// back rune by rune, one U+FFFD per byte of an invalid sequence (Go's utf8.DecodeRune step).
// The padded decoders skip CR/LF anywhere, require the final quantum's padding, and fail with
// Go's CorruptInputError offset (see docs/leaves/L070-base64-hex.md). base64url.decode pads a
// text not ending in '=' to a multiple of four bytes; one past is `illegal base64url string`.
// base64.is_valid answers false for a non-string. hex.decode reports Go's invalid-byte (the
// first in pair order, a trailing odd byte first) and odd-length errors.

import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { isString } from '../core/value.js';

const STD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const HEX_DIGITS = '0123456789abcdef';
const REPLACEMENT = '�';

/** The UTF-8 bytes of `s`; a lone surrogate reads as U+FFFD. */
function utf8Bytes(s) {
  const out = [];
  for (let i = 0; i < s.length; i += 1) {
    let cp = s.codePointAt(i);
    if (cp > 0xffff) i += 1;
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return out;
}

/** The length of the UTF-8 sequence `b0` opens, or 0 when it opens none. */
function seqLen(b0) {
  if (b0 >= 0xc2 && b0 <= 0xdf) return 2;
  if (b0 >= 0xe0 && b0 <= 0xef) return 3;
  if (b0 >= 0xf0 && b0 <= 0xf4) return 4;
  return 0;
}

/** Whether the second byte of a sequence opened by `b0` is in Go's accept range for it. */
function secondOk(b0, b1) {
  if (b0 === 0xe0) return b1 >= 0xa0 && b1 <= 0xbf;
  if (b0 === 0xed) return b1 >= 0x80 && b1 <= 0x9f;
  if (b0 === 0xf0) return b1 >= 0x90 && b1 <= 0xbf;
  if (b0 === 0xf4) return b1 >= 0x80 && b1 <= 0x8f;
  return b1 >= 0x80 && b1 <= 0xbf;
}

/** The code point of the valid sequence of `len` bytes at `i`. */
function seqPoint(bytes, i, len) {
  let cp = bytes[i] & (0x7f >> len);
  for (let k = 1; k < len; k += 1) cp = (cp << 6) | (bytes[i + k] & 0x3f);
  return cp;
}

/** The string of `bytes` read as UTF-8 the way Go ranges over it: one U+FFFD per invalid byte. */
function utf8String(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }
    const len = seqLen(b0);
    let ok = len > 0 && i + len <= bytes.length && secondOk(b0, bytes[i + 1]);
    for (let k = 2; ok && k < len; k += 1) ok = bytes[i + k] >= 0x80 && bytes[i + k] <= 0xbf;
    if (!ok) {
      out += REPLACEMENT;
      i += 1;
      continue;
    }
    out += String.fromCodePoint(seqPoint(bytes, i, len));
    i += len;
  }
  return out;
}

/** The base64 text of `bytes` in `alphabet`, with '=' padding when `pad`. */
function encode64(bytes, alphabet, pad) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 0x03) << 4) | (b1 === undefined ? 0 : b1 >> 4)];
    if (b1 === undefined) out += pad ? '==' : '';
    else if (b2 === undefined) out += alphabet[(b1 & 0x0f) << 2] + (pad ? '=' : '');
    else out += alphabet[((b1 & 0x0f) << 2) | (b2 >> 6)] + alphabet[b2 & 0x3f];
  }
  return out;
}

/** The decode table of `alphabet`: a byte's 6-bit value, or -1. */
function decodeTable(alphabet) {
  const table = new Array(256).fill(-1);
  for (let i = 0; i < alphabet.length; i += 1) table[alphabet.charCodeAt(i)] = i;
  return table;
}

const STD_TABLE = decodeTable(STD_ALPHABET);
const URL_TABLE = decodeTable(URL_ALPHABET);

/** The index past any CR/LF at `i` in `src`. */
function skipNewlines(src, i) {
  let k = i;
  while (k < src.length && (src[k] === 0x0a || src[k] === 0x0d)) k += 1;
  return k;
}

/**
 * One quantum of `src` from `i` under `table`: {q, padAt, next} with up to four 6-bit values
 * and the index of a '=' that ended the quantum (-1 for none), or {errorAt} for an invalid byte.
 */
function collectQuantum(src, i, table) {
  const q = [];
  let k = i;
  while (q.length < 4 && k < src.length) {
    const b = src[k];
    if (b === 0x0a || b === 0x0d) {
      k += 1;
      continue;
    }
    if (b === 0x3d) return { q, padAt: k, next: k + 1 };
    const v = table[b];
    if (v < 0) return { errorAt: k };
    q.push(v);
    k += 1;
  }
  return { q, padAt: -1, next: k };
}

/** The bytes a full quantum `q` decodes to. */
function quantumBytes(q) {
  return [(q[0] << 2) | (q[1] >> 4), ((q[1] & 0x0f) << 4) | (q[2] >> 2), ((q[2] & 0x03) << 6) | q[3]];
}

/**
 * The end of a padded decode: the final quantum `q` (two or three values) whose first '=' is
 * at `padAt`, scanning from `i`. {bytes} appended to `out`, or {errorAt}.
 */
function finishPadded(src, q, padAt, i, out) {
  let next = i;
  if (q.length === 2) {
    const k = skipNewlines(src, i);
    if (k >= src.length) return { errorAt: src.length };
    if (src[k] !== 0x3d) return { errorAt: k - 1 };
    next = k + 1;
    out.push((q[0] << 2) | (q[1] >> 4));
  } else {
    out.push((q[0] << 2) | (q[1] >> 4), ((q[1] & 0x0f) << 4) | (q[2] >> 2));
  }
  const rest = skipNewlines(src, next);
  return rest < src.length ? { errorAt: rest } : { bytes: out };
}

/**
 * Go's padded base64 decode of `src` (bytes) under `table`: {bytes} on success, else
 * {errorAt} with Go's CorruptInputError offset.
 */
function decode64(src, table) {
  const out = [];
  let i = 0;
  for (;;) {
    const r = collectQuantum(src, i, table);
    if (r.errorAt !== undefined) return r;
    if (r.padAt < 0) {
      if (r.q.length === 4) {
        out.push(...quantumBytes(r.q));
        i = r.next;
        continue;
      }
      return r.q.length === 0 ? { bytes: out } : { errorAt: src.length - r.q.length };
    }
    if (r.q.length <= 1) return { errorAt: r.padAt };
    return finishPadded(src, r.q, r.padAt, r.next, out);
  }
}

/**
 * OPA's base64url decode of the string `s`: {bytes}, {errorAt} from the padded decode, or
 * {illegal: true} when the byte length is one past a multiple of four and no '=' ends it.
 */
function decodeUrl(s) {
  const bytes = utf8Bytes(s);
  let text = s;
  if (bytes.length === 0 || bytes[bytes.length - 1] !== 0x3d) {
    const m = bytes.length % 4;
    if (m === 1) return { illegal: true };
    if (m === 2) text += '==';
    else if (m === 3) text += '=';
  }
  return decode64(utf8Bytes(text), URL_TABLE);
}

/** The hex text of `bytes`, lowercase. */
function encodeHex(bytes) {
  let out = '';
  for (const b of bytes) out += HEX_DIGITS[b >> 4] + HEX_DIGITS[b & 0x0f];
  return out;
}

/** A byte's hex value, or -1. */
function hexValue(b) {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x61 && b <= 0x66) return b - 0x57;
  if (b >= 0x41 && b <= 0x46) return b - 0x37;
  return -1;
}

/** Go's hex decode of `src` (bytes): {bytes}, {badByte}, or {odd: true}. */
function decodeHex(src) {
  const out = [];
  for (let i = 0; i + 1 < src.length; i += 2) {
    const hi = hexValue(src[i]);
    if (hi < 0) return { badByte: src[i] };
    const lo = hexValue(src[i + 1]);
    if (lo < 0) return { badByte: src[i + 1] };
    out.push(hi * 16 + lo);
  }
  if (src.length % 2 === 1) {
    const last = src[src.length - 1];
    return hexValue(last) < 0 ? { badByte: last } : { odd: true };
  }
  return { bytes: out };
}

/** Go's %#U of a byte: `U+XXXX`, with the byte quoted when Go prints it. */
function badByteText(b) {
  const u = `U+${b.toString(16).toUpperCase().padStart(4, '0')}`;
  const printable = (b >= 0x20 && b <= 0x7e) || (b >= 0xa1 && b !== 0xad);
  return printable ? `${u} '${String.fromCharCode(b)}'` : u;
}

function base64Encode([raw]) {
  return encode64(utf8Bytes(operandOf('base64.encode', 1, raw, 'string')), STD_ALPHABET, true);
}

function base64Decode([raw]) {
  const r = decode64(utf8Bytes(operandOf('base64.decode', 1, raw, 'string')), STD_TABLE);
  if (r.errorAt !== undefined) throw builtinError('base64.decode', `illegal base64 data at input byte ${r.errorAt}`);
  return utf8String(r.bytes);
}

function base64IsValid([raw]) {
  if (!isString(raw)) return false;
  return decode64(utf8Bytes(raw), STD_TABLE).bytes !== undefined;
}

function base64UrlEncode([raw]) {
  return encode64(utf8Bytes(operandOf('base64url.encode', 1, raw, 'string')), URL_ALPHABET, true);
}

function base64UrlEncodeNoPad([raw]) {
  return encode64(utf8Bytes(operandOf('base64url.encode_no_pad', 1, raw, 'string')), URL_ALPHABET, false);
}

function base64UrlDecodeBuiltin([raw]) {
  const s = operandOf('base64url.decode', 1, raw, 'string');
  const r = decodeUrl(s);
  if (r.illegal) throw builtinError('base64url.decode', `illegal base64url string: ${s}`);
  if (r.errorAt !== undefined) throw builtinError('base64url.decode', `illegal base64 data at input byte ${r.errorAt}`);
  return utf8String(r.bytes);
}

function hexEncode([raw]) {
  return encodeHex(utf8Bytes(operandOf('hex.encode', 1, raw, 'string')));
}

function hexDecode([raw]) {
  const r = decodeHex(utf8Bytes(operandOf('hex.decode', 1, raw, 'string')));
  if (r.badByte !== undefined) throw builtinError('hex.decode', `encoding/hex: invalid byte: ${badByteText(r.badByte)}`);
  if (r.odd) throw builtinError('hex.decode', 'encoding/hex: odd length hex string');
  return utf8String(r.bytes);
}

defineBuiltin('base64.encode', { fn: base64Encode });
defineBuiltin('base64.decode', { fn: base64Decode });
defineBuiltin('base64.is_valid', { fn: base64IsValid });
defineBuiltin('base64url.encode', { fn: base64UrlEncode });
defineBuiltin('base64url.encode_no_pad', { fn: base64UrlEncodeNoPad });
defineBuiltin('base64url.decode', { fn: base64UrlDecodeBuiltin });
defineBuiltin('hex.encode', { fn: hexEncode });
defineBuiltin('hex.decode', { fn: hexDecode });

/** base64UrlDecode(text): the bytes of the base64url `text`, padded or not, or null. */
export function base64UrlDecode(text) {
  const r = decodeUrl(text);
  return r.bytes === undefined ? null : r.bytes;
}
