// L072-uri byte helpers: Go string semantics over UTF-8 byte arrays (net/url works on bytes, so an escape
// error quotes the offending bytes and a decoded component reads back the way Go ranges over a string).

import { isPrint } from '../sprintf/quote.js';

const HEX = '0123456789ABCDEF';
const LOWER_HEX = '0123456789abcdef';
const SHORT_ESCAPES = { 7: 'a', 8: 'b', 9: 't', 10: 'n', 11: 'v', 12: 'f', 13: 'r' };

/** The UTF-8 bytes of `s`; a lone surrogate reads as U+FFFD, as Go reads it. */
export function utf8Bytes(s) {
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

/** Go's utf8.DecodeRune at `i`: [codePoint, size]; an invalid or truncated sequence is [0xFFFD, 1]. */
export function decodeRune(bytes, i) {
  const b0 = bytes[i];
  if (b0 < 0x80) return [b0, 1];
  const range = secondRange(b0);
  if (range === null || i + 1 >= bytes.length) return [0xfffd, 1];
  const b1 = bytes[i + 1];
  if (b1 < range[0] || b1 > range[1]) return [0xfffd, 1];
  if (b0 < 0xe0) return [((b0 & 0x1f) << 6) | (b1 & 0x3f), 2];
  if (i + 2 >= bytes.length || bytes[i + 2] < 0x80 || bytes[i + 2] > 0xbf) return [0xfffd, 1];
  const b2 = bytes[i + 2];
  if (b0 < 0xf0) return [((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f), 3];
  if (i + 3 >= bytes.length || bytes[i + 3] < 0x80 || bytes[i + 3] > 0xbf) return [0xfffd, 1];
  return [((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (bytes[i + 3] & 0x3f), 4];
}

/** The bytes read back as a string the way Go ranges over one: one U+FFFD per byte of an invalid sequence. */
export function bytesToString(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const [cp, size] = decodeRune(bytes, i);
    out += String.fromCodePoint(cp);
    i += size;
  }
  return out;
}

/** Go's strconv.Quote of the byte string: printable runes stand, an invalid byte is \xXX in lowercase hex. */
export function quoteBytes(bytes) {
  let out = '"';
  for (let i = 0; i < bytes.length;) {
    const [cp, size] = decodeRune(bytes, i);
    if (cp === 0xfffd && size === 1 && bytes[i] >= 0x80) {
      out += `\\x${LOWER_HEX[bytes[i] >> 4]}${LOWER_HEX[bytes[i] & 0x0f]}`;
      i += 1;
      continue;
    }
    i += size;
    if (cp === 0x22 || cp === 0x5c) out += `\\${String.fromCodePoint(cp)}`;
    else if (isPrint(cp)) out += String.fromCodePoint(cp);
    else if (SHORT_ESCAPES[cp] !== undefined) out += `\\${SHORT_ESCAPES[cp]}`;
    else if (cp < 0x20 || cp === 0x7f) out += `\\x${LOWER_HEX[cp >> 4]}${LOWER_HEX[cp & 0x0f]}`;
    else if (cp < 0x10000) out += `\\u${cp.toString(16).padStart(4, '0')}`;
    else out += `\\U${cp.toString(16).padStart(8, '0')}`;
  }
  return `${out}"`;
}

export const isHexDigit = (b) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66);
export const hexValue = (b) => (b <= 0x39 ? b - 0x30 : (b & 0xdf) - 0x41 + 10);

/** Go's EscapeError text for the offending bytes: `invalid URL escape ` and the bytes in strconv.Quote form. */
export const escapeError = (bytes) => `invalid URL escape ${quoteBytes(bytes)}`;

/**
 * Go's url.unescape over bytes (modes path, fragment, userinfo share it): %XX a byte, everything else
 * standing. A bad escape throws the EscapeError text. Returns the decoded bytes.
 */
export function unescapeBytes(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x25) {
      out.push(bytes[i]);
      continue;
    }
    if (i + 2 >= bytes.length || !isHexDigit(bytes[i + 1]) || !isHexDigit(bytes[i + 2])) {
      throw escapeError(bytes.slice(i, Math.min(i + 3, bytes.length)));
    }
    out.push(hexValue(bytes[i + 1]) * 16 + hexValue(bytes[i + 2]));
    i += 2;
  }
  return out;
}

const PATH_OK = new Set([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~$&+,/:;=@'].map((c) => c.charCodeAt(0)));

/** Go's url.escape with encodePath: alphanumerics and -_.~$&+,/:;=@ stand, every other byte %XX uppercase. */
export function escapePathBytes(bytes) {
  const out = [];
  for (const b of bytes) {
    if (PATH_OK.has(b)) out.push(b);
    else out.push(0x25, HEX.charCodeAt(b >> 4), HEX.charCodeAt(b & 0x0f));
  }
  return out;
}

export const bytesEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
