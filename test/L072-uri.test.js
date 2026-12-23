// L072-uri: uri.parse, uri.is_valid (DESIGN.md "Leaves").
// Expected outcomes match OPA v1.23.0 (topdown's uri builtins over Go's net/url and netip).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rego } from '../src/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXAMPLES = JSON.parse(readFileSync(join(HERE, '..', 'examples', 'L072-uri.json'), 'utf8'));

const run = (query, opts = {}) => rego({ query, ...opts });
const evalExpr = (query, opts = {}) => JSON.parse(run(query, opts)).map((r) => r.expressions[r.expressions.length - 1].value);
const strictErr = (query, opts = {}) => () => run(query, { strict: true, ...opts });
const parse = (s) => evalExpr(`uri.parse(${JSON.stringify(s)})`)[0];
const isValid = (s) => evalExpr(`uri.is_valid(${JSON.stringify(s)})`)[0];

function assertRegoError(fn, code, expectedMessage) {
  assert.throws(fn, (err) => {
    assert.equal(err.name, 'RegoError');
    assert.equal(err.code, code);
    assert.equal(err.message, expectedMessage);
    return true;
  });
}

function runExampleCase(c) {
  const opts = { modules: c.modules ?? [], query: c.query, strict: c.strict === true };
  if (c.data !== undefined) opts.data = c.data;
  if (c.input !== undefined) opts.input = c.input;
  if (c.expect.error) {
    assertRegoError(() => rego(opts), c.expect.error.code, c.expect.error.contains);
    return;
  }
  const rows = JSON.parse(rego(opts));
  assert.deepEqual(rows.map((r) => r.bindings), c.expect.result);
}

test('all examples/L072-uri.json cases pass (25 OPA conformance cases)', () => {
  assert.equal(EXAMPLES.length, 25);
  for (const c of EXAMPLES) runExampleCase(c);
});

test('uri.parse: components, scheme lowercased, host case kept, userinfo dropped', () => {
  assert.deepEqual(parse('HTTPS://user:pass@EXAMPLE.com:8080/a/b?q=1#top'), {
    scheme: 'https', hostname: 'EXAMPLE.com', port: '8080', path: '/a/b', raw_path: '/a/b', raw_query: 'q=1', fragment: 'top',
  });
  assert.deepEqual(parse('https://example.com'), { scheme: 'https', hostname: 'example.com' });
  assert.deepEqual(parse(''), {});
  assert.deepEqual(parse('mailto:user@example.com'), { scheme: 'mailto' });
  assert.deepEqual(parse('//example.com:80/p'), { hostname: 'example.com', port: '80', path: '/p', raw_path: '/p' });
  assert.deepEqual(parse('foo/bar?x#y'), { path: 'foo/bar', raw_path: 'foo/bar', raw_query: 'x', fragment: 'y' });
  assert.deepEqual(parse('http://:8080/p'), { scheme: 'http', port: '8080', path: '/p', raw_path: '/p' });
  assert.deepEqual(parse('http://example.com:/p'), { scheme: 'http', hostname: 'example.com', path: '/p', raw_path: '/p' });
});

test('uri.parse: path decoding and raw_path follow Go setPath', () => {
  assert.deepEqual(parse('https://e.com/a%2Fb'), { scheme: 'https', hostname: 'e.com', path: '/a/b', raw_path: '/a%2Fb' });
  assert.deepEqual(parse('https://e.com/a%2fb').raw_path, '/a%2fb');
  assert.deepEqual(parse('https://e.com/a%21b').raw_path, '/a!b');
  assert.deepEqual(parse('https://e.com/%41').raw_path, '/%41');
  assert.deepEqual(parse('https://e.com/%C3%A9').raw_path, '/é');
  assert.deepEqual(parse('https://e.com/café').raw_path, '/café');
  assert.deepEqual(parse('https://e.com/%FF'), { scheme: 'https', hostname: 'e.com', path: '/�', raw_path: '/�' });
  assert.deepEqual(parse('https://e.com/%ff').raw_path, '/%ff');
  assert.deepEqual(parse('https://e.com/a/../b').path, '/a/../b');
  assert.deepEqual(parse('https://e.com/p#frag%20ment').fragment, 'frag ment');
  assert.deepEqual(parse('https://e.com/p?q=%zz').raw_query, 'q=%zz');
});

test('uri.parse: bracketed hosts, zones and splitHostPort quirks', () => {
  assert.deepEqual(parse('http://[::1]:8080/p'), { scheme: 'http', hostname: '::1', port: '8080', path: '/p', raw_path: '/p' });
  assert.deepEqual(parse('http://[fe80::1%25eth0]/').hostname, 'fe80::1%eth0');
  assert.deepEqual(parse('http://[fe80::1%25et:80]/'), { scheme: 'http', hostname: 'fe80::1%et:80', path: '/', raw_path: '/' });
  assert.deepEqual(parse('http://[fe80::1%25et:80]:90/').port, '90');
  assert.deepEqual(parse('http://[::ffff:1.2.3.4]/').hostname, '::ffff:1.2.3.4');
  assert.deepEqual(parse('http://foo]bar:80/'), { scheme: 'http', hostname: 'foo]bar', port: '80', path: '/', raw_path: '/' });
});

test('uri.parse: Go error text is exact, fragment errors quote the whole input', () => {
  const cases = [
    ['https://example.com/%zz', 'uri.parse: parse "https://example.com/%zz": invalid URL escape "%zz"'],
    ['https://example.com/%', 'uri.parse: parse "https://example.com/%": invalid URL escape "%"'],
    ['://x', 'uri.parse: parse "://x": missing protocol scheme'],
    ['1http://x/', 'uri.parse: parse "1http://x/": first path segment in URL cannot contain colon'],
    ['http://example.com:abc/', 'uri.parse: parse "http://example.com:abc/": invalid port ":abc" after host'],
    ['http://example.com:8:9x/', 'uri.parse: parse "http://example.com:8:9x/": invalid port ":8:9x" after host'],
    ['http://exa mple.com/', 'uri.parse: parse "http://exa mple.com/": invalid character " " in host name'],
    ['http://exa^mple.com/', 'uri.parse: parse "http://exa^mple.com/": invalid character "^" in host name'],
    ['http://foo[bar/', 'uri.parse: parse "http://foo[bar/": invalid IP-literal'],
    ['http://[::1/', 'uri.parse: parse "http://[::1/": missing \']\' in host'],
    ['http://[::1]x/', 'uri.parse: parse "http://[::1]x/": invalid port "x" after host'],
    ['http://[1.2.3.4]/', 'uri.parse: parse "http://[1.2.3.4]/": invalid IP-literal'],
    ['http://[]/', 'uri.parse: parse "http://[]/": invalid host: ParseAddr(""): unable to parse IP'],
    ['http://[v1.fe80]/', 'uri.parse: parse "http://[v1.fe80]/": invalid host: ParseAddr("v1.fe80"): unexpected character (at "v1.fe80")'],
    ['http://[1:2:3:4:5:6:7]/', 'uri.parse: parse "http://[1:2:3:4:5:6:7]/": invalid host: ParseAddr("1:2:3:4:5:6:7"): address string too short'],
    ['http://[fe80::1%25]/', 'uri.parse: parse "http://[fe80::1%25]/": invalid host: ParseAddr("fe80::1%"): zone must be a non-empty string'],
    ['http://a<b@example.com/', 'uri.parse: parse "http://a<b@example.com/": net/url: invalid userinfo'],
    ['http://user name@example.com/', 'uri.parse: parse "http://user name@example.com/": net/url: invalid userinfo'],
    ['http://example.com/\x01', 'uri.parse: parse "http://example.com/\\x01": net/url: invalid control character in URL'],
    ['http://example.com/%zz#%zz', 'uri.parse: parse "http://example.com/%zz": invalid URL escape "%zz"'],
    ['a:#%zz', 'uri.parse: parse "a:#%zz": invalid URL escape "%zz"'],
    ['http://[::1%2]/', 'uri.parse: parse "http://[::1%2]/": invalid URL escape "%2"'],
    ['http://example.com/%€', 'uri.parse: parse "http://example.com/%€": invalid URL escape "%\\xe2\\x82"'],
  ];
  for (const [input, message] of cases) {
    assertRegoError(strictErr(`uri.parse(${JSON.stringify(input)})`), 'eval_builtin_error', message);
  }
});

test('uri.is_valid: empty is false, parse success otherwise', () => {
  assert.equal(isValid(''), false);
  assert.equal(isValid('https://example.com/path?q=1'), true);
  assert.equal(isValid('#'), true);
  assert.equal(isValid('?'), true);
  assert.equal(isValid('//'), true);
  assert.equal(isValid(' '), true);
  assert.equal(isValid('http://[invalid'), false);
  assert.equal(isValid('http://example.com:99999/'), true);
  assert.equal(isValid('http://example.com:abc/'), false);
  assert.equal(isValid('mailto:user@example.com'), true);
  assert.equal(isValid('http://x/p#\x01'), true);
  assert.equal(isValid('http://x/\x01'), false);
});

test('uri.parse / uri.is_valid: operand types and undefined', () => {
  assertRegoError(strictErr('uri.parse(input.x)', { input: '{"x": 1}' }), 'eval_type_error', 'uri.parse: operand 1 must be string but got number');
  assertRegoError(strictErr('uri.parse(input.x)', { input: '{"x": null}' }), 'eval_type_error', 'uri.parse: operand 1 must be string but got null');
  assertRegoError(strictErr('uri.is_valid(input.x)', { input: '{"x": []}' }), 'eval_type_error', 'uri.is_valid: operand 1 must be string but got array');
  assert.deepEqual(JSON.parse(run('x = uri.parse(input.missing)')), []);
  assert.deepEqual(JSON.parse(run('x = uri.is_valid(input.missing)')), []);
});

test('uri.parse: non-strict errors leave the call undefined', () => {
  assert.deepEqual(JSON.parse(run('x = uri.parse("http://[::1")')), []);
  assert.deepEqual(JSON.parse(run('x = uri.parse("https://example.com/%zz")')), []);
});
