// L072-uri: uri.parse, uri.is_valid (Go's net/url). Its row is in DESIGN.md "Leaves".
//
// Matches OPA v1.23.0 (topdown's uri builtins over Go's net/url.Parse and netip.ParseAddr):
// - The fragment is cut at the first '#' before anything else: control bytes are rejected in the part before
//   it only, every error of the main parse quotes that part in Go's `parse "...": ...` form, and a fragment
//   escape error quotes the whole input. The fragment is unescaped last, after the main parse succeeds.
// - The scheme is [A-Za-z][A-Za-z0-9+.-]* before a ':', lowercased; a leading ':' is "missing protocol
//   scheme", and a relative reference whose first path segment holds a ':' is refused. The query is cut at
//   the first '?' of what follows the scheme, before the authority is read, and is never validated.
// - A rest not starting with '/' under a scheme is opaque (only scheme, query and fragment survive). A rest
//   starting with '//' carries an authority: userinfo after the last '@' (validated after the host), then
//   the host. A bracketed host ends at the last ']', its port is checked before its characters, a %25 zone
//   is unescaped under the zone rules, and the address is validated by netip.ParseAddr (an IPv4 address in
//   brackets is "invalid IP-literal"). A reg-name host splits its port at the first ':'; one scan then
//   rejects bad escapes (a byte under 0x80 other than %25) and invalid characters in string order.
// - The path is unescaped; raw_path is the path as written when Go's default escaping of the decoded path
//   differs, else the decoded path. uri.parse reports scheme, hostname, port, path, raw_path, raw_query
//   and fragment, each only when non-empty (hostname and port by Go's splitHostPort). uri.is_valid is
//   false for the empty string and otherwise reports whether the parse succeeds.

import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { objectOf } from '../core/value.js';
import { bytesEqual, bytesToString, escapeError, escapePathBytes, hexValue, isHexDigit, quoteBytes, unescapeBytes, utf8Bytes } from './uri/bytes.js';
import { parseAddr } from './uri/netip.js';

const byteSet = (chars) => new Set([...chars].map((c) => c.charCodeAt(0)));
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const HOST_OK = byteSet(`${ALNUM}-_.~!$&'()*+,;=:[]<>"`);
const ZONE_ESCAPE_OK = byteSet(`${ALNUM}-_.~!$&'()*+,;=:[]<>" %`);
const USERINFO_OK = byteSet(`${ALNUM}-_.~!$&'()*+,;=:%@`);
const isDigit = (b) => b >= 0x30 && b <= 0x39;

/** Go's validOptionalPort: empty, or ':' followed by ASCII digits only (none is fine). */
function validOptionalPort(port) {
  if (port.length === 0) return true;
  if (port[0] !== 0x3a) return false;
  return port.slice(1).every(isDigit);
}

/**
 * One scan of host bytes in Go's unescape-with-validation form: an escape is checked (host mode refuses a
 * byte under 0x80 other than %25; zone mode refuses a byte outside the zone set) and decoded, a raw byte
 * outside the host set is an invalid-character error, the first failure in string order standing.
 */
function scanHost(bytes, mode) {
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b !== 0x25) {
      if (b < 0x80 && !HOST_OK.has(b)) throw `invalid character ${quoteBytes([b])} in host name`;
      out.push(b);
      continue;
    }
    if (i + 2 >= bytes.length || !isHexDigit(bytes[i + 1]) || !isHexDigit(bytes[i + 2])) {
      throw escapeError(bytes.slice(i, Math.min(i + 3, bytes.length)));
    }
    const esc = bytes.slice(i, i + 3);
    const v = hexValue(bytes[i + 1]) * 16 + hexValue(bytes[i + 2]);
    if (mode === 'host' && hexValue(bytes[i + 1]) < 8 && !(bytes[i + 1] === 0x32 && bytes[i + 2] === 0x35)) throw escapeError(esc);
    if (mode === 'zone' && !ZONE_ESCAPE_OK.has(v)) throw escapeError(esc);
    out.push(v);
    i += 2;
  }
  return out;
}

/** The index of the %25 zone marker in host bytes before the closing bracket, or -1. */
function zoneIndex(host, closeIdx) {
  for (let i = 0; i + 2 < closeIdx; i++) {
    if (host[i] === 0x25 && host[i + 1] === 0x32 && host[i + 2] === 0x35) return i;
  }
  return -1;
}

/** Go's parseHost for a bracketed host: the address literal ends at the last ']'. */
function parseBracketHost(host) {
  const i = host.lastIndexOf(0x5d);
  if (i < 0) throw "missing ']' in host";
  const colonPort = host.slice(i + 1);
  if (!validOptionalPort(colonPort)) throw `invalid port ${quoteBytes(colonPort)} after host`;
  const zone = zoneIndex(host, i);
  if (zone >= 0) {
    const host1 = scanHost(host.slice(0, zone), 'host');
    const host2 = scanHost(host.slice(zone, i), 'zone');
    try {
      parseAddr([...host1.slice(1), ...host2]);
    } catch (err) {
      throw `invalid host: ${err}`;
    }
    return [...host1, ...host2, ...host.slice(i)];
  }
  const scanned = scanHost(host.slice(0, i), 'host');
  let is4;
  try {
    is4 = parseAddr(scanned.slice(1));
  } catch (err) {
    throw `invalid host: ${err}`;
  }
  if (is4) throw 'invalid IP-literal';
  return [...scanned, 0x5d, ...colonPort];
}

/** Go's parseHost: a '[' anywhere past the first byte is an invalid IP-literal, checked before all else. */
function parseHost(host) {
  if (host.length > 1 && host.indexOf(0x5b, 1) >= 0) throw 'invalid IP-literal';
  if (host[0] === 0x5b) return parseBracketHost(host);
  const ci = host.indexOf(0x3a);
  const hostPart = ci >= 0 ? host.slice(0, ci) : host;
  const colonPort = ci >= 0 ? host.slice(ci) : [];
  if (!validOptionalPort(colonPort)) throw `invalid port ${quoteBytes(colonPort)} after host`;
  return [...scanHost(hostPart, 'host'), ...colonPort];
}

/** Go's parseUserinfo: the character set first, then each side of the first ':' unescaped. */
function parseUserinfo(userinfo) {
  if (!userinfo.every((b) => USERINFO_OK.has(b))) throw 'net/url: invalid userinfo';
  const ci = userinfo.indexOf(0x3a);
  if (ci < 0) unescapeBytes(userinfo);
  else {
    unescapeBytes(userinfo.slice(0, ci));
    unescapeBytes(userinfo.slice(ci + 1));
  }
}

/** Go's parseAuthority: the host after the last '@' is read (and can fail) before the userinfo. */
function parseAuthority(authority) {
  const at = authority.lastIndexOf(0x40);
  if (at < 0) return parseHost(authority);
  const host = parseHost(authority.slice(at + 1));
  parseUserinfo(authority.slice(0, at));
  return host;
}

/** Go's getScheme: the scheme bytes lowercased and the rest, or no scheme and the whole input as rest. */
function getScheme(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const alpha = (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
    if (alpha) continue;
    if (isDigit(b) || b === 0x2b || b === 0x2d || b === 0x2e) {
      if (i === 0) return ['', bytes];
      continue;
    }
    if (b === 0x3a) {
      if (i === 0) throw 'missing protocol scheme';
      return [bytesToString(bytes.slice(0, i)).toLowerCase(), bytes.slice(i + 1)];
    }
    return ['', bytes];
  }
  return ['', bytes];
}

/** Go's setPath: the decoded path, and raw_path as the written path when the default escaping differs. */
function setPath(p) {
  const path = unescapeBytes(p);
  return { path, rawPath: bytesEqual(escapePathBytes(path), p) ? path : p };
}

/** The parse of the part before any '#': scheme, host, path and query as bytes. Throws Go's inner text. */
function parseMain(main) {
  if (main.some((b) => b < 0x20 || b === 0x7f)) throw 'net/url: invalid control character in URL';
  const [scheme, rest] = getScheme(main);
  const qi = rest.indexOf(0x3f);
  const rawQuery = qi >= 0 ? rest.slice(qi + 1) : [];
  const restPath = qi >= 0 ? rest.slice(0, qi) : rest;
  if (restPath[0] !== 0x2f) {
    if (scheme !== '') return { scheme, host: [], path: [], rawPath: [], rawQuery };
    const slash = restPath.indexOf(0x2f);
    const segment = slash >= 0 ? restPath.slice(0, slash) : restPath;
    if (segment.includes(0x3a)) throw 'first path segment in URL cannot contain colon';
    return { scheme, host: [], ...setPath(restPath), rawQuery };
  }
  if (restPath[1] === 0x2f) {
    const afterSlashes = restPath.slice(2);
    const slash = afterSlashes.indexOf(0x2f);
    const authority = slash >= 0 ? afterSlashes.slice(0, slash) : afterSlashes;
    const pathPart = slash >= 0 ? afterSlashes.slice(slash) : [];
    return { scheme, host: parseAuthority(authority), ...setPath(pathPart), rawQuery };
  }
  return { scheme, host: [], ...setPath(restPath), rawQuery };
}

/** Go's splitHostPort: the port after the last ':' when it is a valid optional port, brackets stripped. */
function splitHostPort(host) {
  const colon = host.lastIndexOf(0x3a);
  let hostPart = host;
  let portPart = [];
  if (colon >= 0 && validOptionalPort(host.slice(colon))) {
    hostPart = host.slice(0, colon);
    portPart = host.slice(colon + 1);
  }
  if (hostPart[0] === 0x5b && hostPart[hostPart.length - 1] === 0x5d) hostPart = hostPart.slice(1, -1);
  return [hostPart, portPart];
}

/** The whole parse: the main part first (its errors quote it), the fragment last (its errors quote all). */
function parseURI(s) {
  const bytes = utf8Bytes(s);
  const hi = bytes.indexOf(0x23);
  const main = hi >= 0 ? bytes.slice(0, hi) : bytes;
  let parsed;
  try {
    parsed = parseMain(main);
  } catch (err) {
    throw builtinError('uri.parse', `parse ${quoteBytes(main)}: ${err}`);
  }
  let fragment = [];
  if (hi >= 0) {
    try {
      fragment = unescapeBytes(bytes.slice(hi + 1));
    } catch (err) {
      throw builtinError('uri.parse', `parse ${quoteBytes(bytes)}: ${err}`);
    }
  }
  return { ...parsed, fragment };
}

function uriParse([raw]) {
  const parsed = parseURI(operandOf('uri.parse', 1, raw, 'string'));
  const [hostPart, portPart] = splitHostPort(parsed.host);
  const entries = [];
  if (parsed.scheme !== '') entries.push(['scheme', parsed.scheme]);
  if (hostPart.length > 0) entries.push(['hostname', bytesToString(hostPart)]);
  if (portPart.length > 0) entries.push(['port', bytesToString(portPart)]);
  if (parsed.path.length > 0) entries.push(['path', bytesToString(parsed.path)], ['raw_path', bytesToString(parsed.rawPath)]);
  if (parsed.rawQuery.length > 0) entries.push(['raw_query', bytesToString(parsed.rawQuery)]);
  if (parsed.fragment.length > 0) entries.push(['fragment', bytesToString(parsed.fragment)]);
  return objectOf(entries);
}

function uriIsValid([raw]) {
  const s = operandOf('uri.is_valid', 1, raw, 'string');
  if (s === '') return false;
  try {
    parseURI(s);
    return true;
  } catch {
    return false;
  }
}

defineBuiltin('uri.parse', { fn: uriParse });
defineBuiltin('uri.is_valid', { fn: uriIsValid });
