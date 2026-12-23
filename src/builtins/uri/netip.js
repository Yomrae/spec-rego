// L072-uri: Go's netip.ParseAddr over the decoded bracketed-host bytes, as net/url's parseHost calls it.
// Only validity and the IPv4/IPv6 distinction matter here, plus ParseAddr's exact error text: every failure
// throws the inner message (without the `ParseAddr("..."):` prefix, which the caller adds).

import { isHexDigit, quoteBytes } from './bytes.js';

const at = (bytes) => ` (at ${quoteBytes(bytes)})`;
const isDigit = (b) => b >= 0x30 && b <= 0x39;

/** netip.parseIPv4: dotted quad, no leading zeros, each field 0-255. Throws the inner message. */
function parseIPv4(s) {
  let val = 0;
  let pos = 0;
  let digLen = 0;
  for (let i = 0; i < s.length; i++) {
    const b = s[i];
    if (isDigit(b)) {
      if (digLen === 1 && val === 0) throw 'IPv4 field has octet with leading zero';
      val = val * 10 + (b - 0x30);
      digLen++;
      if (val > 255) throw 'IPv4 field has value >255';
    } else if (b === 0x2e) {
      if (i === 0 || i === s.length - 1 || s[i - 1] === 0x2e) throw `IPv4 field must have at least one digit${at(s.slice(i))}`;
      if (pos === 3) throw 'IPv4 address too long';
      pos++;
      val = 0;
      digLen = 0;
    } else {
      throw `unexpected character${at(s.slice(i))}`;
    }
  }
  if (pos < 3) throw 'IPv4 address too short';
}

/** The embedded-IPv4 position checks of netip.parseIPv6, before the dotted quad itself is read. */
function checkEmbedded(i, ellipsis, s) {
  if (i + 4 > 16) {
    if (ellipsis >= 0) throw `too many hex fields to fit an embedded IPv4 at the end of the address${at(s)}`;
    throw `embedded IPv4 address must replace the final 2 fields of the address${at(s)}`;
  }
  if (ellipsis < 0 && i + 4 < 16) {
    throw `embedded IPv4 address must replace the final 2 fields of the address${at(s)}`;
  }
}

/** The address part of a zoned IPv6 string: a % zone needs a colon before it and a non-empty zone. */
function splitZone(s) {
  const zi = s.indexOf(0x25);
  if (zi < 0) return s;
  const addrPart = s.slice(0, zi);
  if (!addrPart.includes(0x3a)) throw 'missing IPv6 address';
  if (zi === s.length - 1) throw 'zone must be a non-empty string';
  return addrPart;
}

/** One hex group of netip.parseIPv6 and the colon after it: the next state, or done at the address end. */
function groupStep(s, i, ellipsis) {
  let j = 0;
  while (j < s.length && isHexDigit(s[j])) j++;
  if (j === 0) throw `each colon-separated field must have at least one digit${at(s)}`;
  if (j > 4) throw `each group must have 4 or less digits${at(s)}`;
  if (j < s.length && s[j] === 0x2e) {
    checkEmbedded(i, ellipsis, s);
    parseIPv4(s);
    return { i: i + 4, s: [], ellipsis, done: true };
  }
  const next = s.slice(j);
  if (next.length === 0) return { i: i + 2, s: next, ellipsis, done: true };
  if (next[0] !== 0x3a) throw `unexpected character, want colon${at(next)}`;
  if (next.length === 1) throw `colon must be followed by more characters${at(next)}`;
  const afterColon = next.slice(1);
  if (afterColon[0] !== 0x3a) return { i: i + 2, s: afterColon, ellipsis, done: false };
  if (ellipsis >= 0) throw `multiple :: in address${at(afterColon)}`;
  const afterEllipsis = afterColon.slice(1);
  return { i: i + 2, s: afterEllipsis, ellipsis: i + 2, done: afterEllipsis.length === 0 };
}

/** netip.parseIPv6, zone included: groups of 1-4 hex digits, one :: at most, an IPv4 tail allowed. */
function parseIPv6(s0) {
  let s = splitZone(s0);
  let ellipsis = -1;
  if (s.length >= 2 && s[0] === 0x3a && s[1] === 0x3a) {
    ellipsis = 0;
    s = s.slice(2);
    if (s.length === 0) return;
  }
  let i = 0;
  while (i < 16) {
    const step = groupStep(s, i, ellipsis);
    i = step.i;
    s = step.s;
    ellipsis = step.ellipsis;
    if (step.done) break;
  }
  if (s.length > 0) throw `trailing garbage after address${at(s)}`;
  if (i < 16) {
    if (ellipsis < 0) throw 'address string too short';
  } else if (ellipsis >= 0) {
    throw 'the :: must expand to at least one field of zeros';
  }
}

/**
 * netip.ParseAddr: the first '.', ':' or '%' routes to the IPv4 or IPv6 reader. Returns true for an IPv4
 * address; throws `ParseAddr("..."): <inner>` in Go's words otherwise.
 */
export function parseAddr(s) {
  try {
    for (let i = 0; i < s.length; i++) {
      if (s[i] === 0x2e) {
        parseIPv4(s);
        return true;
      }
      if (s[i] === 0x3a || s[i] === 0x25) {
        parseIPv6(s);
        return false;
      }
    }
    throw 'unable to parse IP';
  } catch (err) {
    throw `ParseAddr(${quoteBytes(s)}): ${err}`;
  }
}
