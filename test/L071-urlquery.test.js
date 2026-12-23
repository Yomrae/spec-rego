// L071-urlquery: urlquery.encode, .decode, .encode_object, .decode_object (DESIGN.md "Leaves").
// Expected outcomes match OPA v1.23.0 (v1/topdown/encoding.go over Go's net/url).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rego } from '../src/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXAMPLES = JSON.parse(readFileSync(join(HERE, '..', 'examples', 'L071-urlquery.json'), 'utf8'));

const run = (query, opts = {}) => rego({ query, ...opts });
const evalExpr = (query, opts = {}) => JSON.parse(run(query, opts)).map((r) => r.expressions[r.expressions.length - 1].value);
const strictErr = (query, opts = {}) => () => run(query, { strict: true, ...opts });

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
  const rows = JSON.parse(rego(opts));
  assert.deepEqual(rows.map((r) => r.bindings), c.expect.result);
}

test('all examples/L071-urlquery.json cases pass (11 OPA conformance cases)', () => {
  assert.equal(EXAMPLES.length, 11);
  for (const c of EXAMPLES) runExampleCase(c);
});

test('urlquery.encode: QueryEscape set, space to +, UTF-8 bytes, NUL, astral, lone surrogate', () => {
  assert.deepEqual(evalExpr('urlquery.encode("AZaz09-_.~")'), ['AZaz09-_.~']);
  assert.deepEqual(evalExpr('urlquery.encode(" ")'), ['+']);
  assert.deepEqual(evalExpr('urlquery.encode("!*\'()")'), ['%21%2A%27%28%29']);
  assert.deepEqual(evalExpr('urlquery.encode("%+&=/?#[]@:;,")'), ['%25%2B%26%3D%2F%3F%23%5B%5D%40%3A%3B%2C']);
  assert.deepEqual(evalExpr('urlquery.encode("")'), ['']);
  assert.deepEqual(evalExpr('urlquery.encode("\\u00e9\\ud83d\\ude00")'), ['%C3%A9%F0%9F%98%80']);
  assert.deepEqual(evalExpr('urlquery.encode("\\u0000\\n\\t\\u007f")'), ['%00%0A%09%7F']);
  assert.deepEqual(evalExpr('urlquery.encode("\\ud800")'), ['%EF%BF%BD']);
  assert.deepEqual(evalExpr('urlquery.encode("a b+c")'), ['a+b%2Bc']);
});

test('urlquery.decode: + to space, hex either case, bytes read as Go runes', () => {
  assert.deepEqual(evalExpr('urlquery.decode("a+b")'), ['a b']);
  assert.deepEqual(evalExpr('urlquery.decode("%41%2f%2F")'), ['A//']);
  assert.deepEqual(evalExpr('urlquery.decode("%00")'), ['\u0000']);
  assert.deepEqual(evalExpr('urlquery.decode("%C3%A9%e2%82%ac")'), ['é€']);
  assert.deepEqual(evalExpr('urlquery.decode("%FF")'), ['�']);
  assert.deepEqual(evalExpr('urlquery.decode("%ED%A0%80")'), ['���']);
  assert.deepEqual(evalExpr('urlquery.decode("%C0%80")'), ['��']);
  assert.deepEqual(evalExpr('urlquery.decode("%F0%9F%98")'), ['���']);
  assert.deepEqual(evalExpr('urlquery.decode("")'), ['']);
  assert.deepEqual(evalExpr('urlquery.decode(urlquery.encode("a b+c%d"))'), ['a b+c%d']);
});

test('urlquery.decode: Go invalid URL escape errors, quoted three bytes', () => {
  assertRegoError(strictErr('urlquery.decode("%zz")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%zz"');
  assertRegoError(strictErr('urlquery.decode("%2")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%2"');
  assertRegoError(strictErr('urlquery.decode("a%")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%"');
  assertRegoError(strictErr('urlquery.decode("%%41")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%%4"');
  assertRegoError(strictErr('urlquery.decode("%2G")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%2G"');
  assertRegoError(strictErr('urlquery.decode("%\\"x")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%\\"x"');
  assertRegoError(strictErr('urlquery.decode("%\\n1")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%\\n1"');
  assertRegoError(strictErr('urlquery.decode("%\\u00011")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%\\x011"');
  assertRegoError(strictErr('urlquery.decode("%\\u20ac")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%\\xe2\\x82"');
  assertRegoError(strictErr('urlquery.decode("%\\u00a01")'), 'eval_builtin_error', 'urlquery.decode: invalid URL escape "%\\u00a0"');
});

test('operand type errors name the operand and the type got', () => {
  assertRegoError(strictErr('urlquery.encode(input.x)', { input: '{"x": 1}' }), 'eval_type_error', 'urlquery.encode: operand 1 must be string but got number');
  assertRegoError(strictErr('urlquery.decode(input.x)', { input: '{"x": true}' }), 'eval_type_error', 'urlquery.decode: operand 1 must be string but got boolean');
  assertRegoError(strictErr('urlquery.decode_object(input.x)', { input: '{"x": ["a"]}' }), 'eval_type_error', 'urlquery.decode_object: operand 1 must be string but got array');
  assertRegoError(strictErr('urlquery.encode_object(input.x)', { input: '{"x": "s"}' }), 'eval_type_error', 'urlquery.encode_object: operand 1 must be object but got string');
  assertRegoError(strictErr('urlquery.encode_object(input.x)', { input: '{"x": null}' }), 'eval_type_error', 'urlquery.encode_object: operand 1 must be object but got null');
});

test('urlquery.encode_object: sorted keys, escapes, arrays repeat, sets in set order', () => {
  assert.deepEqual(evalExpr('urlquery.encode_object({})'), ['']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"b": "2", "a": "1"})'), ['a=1&b=2']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"a2": "1", "a10": "2", "a": "3"})'), ['a=3&a10=2&a2=1']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"a b": "1", "a+b": "2", "a%20b": "3"})'), ['a+b=1&a%2520b=3&a%2Bb=2']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"a": ["2", "10", "1"]})'), ['a=2&a=10&a=1']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"a": {"z", "a", "m"}})'), ['a=a&a=m&a=z']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"a": []})'), ['']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"": ["", "x"]})'), ['=&=x']);
  assert.deepEqual(evalExpr('urlquery.encode_object({"\\u00e9": "1", "e": "2", "\\ufffd": "4", "\\ud800\\udc00": "3"})'), ['e=2&%C3%A9=1&%EF%BF%BD=4&%F0%90%80%80=3']);
});

test('urlquery.encode_object: non-string keys stringify as compact JSON, later wins a collision', () => {
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "a"})', { input: '{"k": 1e2}' }), ['1e2=a']);
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "a"})', { input: '{"k": 1.50}' }), ['1.50=a']);
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "a"})', { input: '{"k": -0}' }), ['-0=a']);
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "a"})', { input: '{"k": true}' }), ['true=a']);
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "a"})', { input: '{"k": ["<a>&"]}' }), ['%5B%22%5Cu003ca%5Cu003e%5Cu0026%22%5D=a']);
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "v"})', { input: '{"k": ["b", "a"]}' }), ['%5B%22b%22%2C%22a%22%5D=v']);
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "v"})', { input: '{"k": {"b": 2, "a": 1}}' }), ['%7B%22a%22%3A1%2C%22b%22%3A2%7D=v']);
  assert.deepEqual(evalExpr('k := input.k; urlquery.encode_object({k: "v"})', { input: '{"k": {"10": "s", "2": "n"}}' }), ['%7B%2210%22%3A%22s%22%2C%222%22%3A%22n%22%7D=v']);
  assert.deepEqual(evalExpr('urlquery.encode_object(object.union({1: "a"}, {"b": "c"}))'), ['1=a&b=c']);
  assert.deepEqual(evalExpr('o := object.union({1: "a"}, {"1": "b"}); urlquery.encode_object(o)'), ['1=b']);
  assert.deepEqual(evalExpr('o := object.union({1: ["x", "y"]}, {"1": "b"}); urlquery.encode_object(o)'), ['1=b']);
  assert.deepEqual(evalExpr('o := object.union({1: "a"}, {"1": []}); urlquery.encode_object(o)'), ['']);
});

test('urlquery.encode_object: values must be string, array[string], or set[string]', () => {
  const msg = 'urlquery.encode_object: operand 1 values must be string, array[string], or set[string]';
  assertRegoError(strictErr('urlquery.encode_object(input.x)', { input: '{"x": {"a": 1}}' }), 'eval_type_error', msg);
  assertRegoError(strictErr('urlquery.encode_object(input.x)', { input: '{"x": {"a": [1]}}' }), 'eval_type_error', msg);
  assertRegoError(strictErr('urlquery.encode_object(input.x)', { input: '{"x": {"a": [["x"]]}}' }), 'eval_type_error', msg);
  assertRegoError(strictErr('urlquery.encode_object(input.x)', { input: '{"x": {"a": {"b": "c"}}}' }), 'eval_type_error', msg);
  assertRegoError(strictErr('s := {"a", input.v}; urlquery.encode_object({"k": s})', { input: '{"v": 1}' }), 'eval_type_error', msg);
  // A bad value under a key a later key stringifies over is never validated.
  assert.deepEqual(evalExpr('o := object.union({1: 999}, {"1": "ok"}); urlquery.encode_object(o)'), ['1=ok']);
  assertRegoError(strictErr('o := object.union({1: "ok"}, {"1": 999}); urlquery.encode_object(o)'), 'eval_type_error', msg);
});

test('urlquery.decode_object: ParseQuery gathering, empty parts, first = splits', () => {
  assert.deepEqual(evalExpr('urlquery.decode_object("")'), [{}]);
  assert.deepEqual(evalExpr('urlquery.decode_object("a=1&b=2&a=3")'), [{ a: ['1', '3'], b: ['2'] }]);
  assert.deepEqual(evalExpr('urlquery.decode_object("a")'), [{ a: [''] }]);
  assert.deepEqual(evalExpr('urlquery.decode_object("=v")'), [{ '': ['v'] }]);
  assert.deepEqual(evalExpr('urlquery.decode_object("a==b")'), [{ a: ['=b'] }]);
  assert.deepEqual(evalExpr('urlquery.decode_object("a=1&&b=2&")'), [{ a: ['1'], b: ['2'] }]);
  assert.deepEqual(evalExpr('urlquery.decode_object("&")'), [{}]);
  assert.deepEqual(evalExpr('urlquery.decode_object("a=b+c&%41=%2B")'), [{ A: ['+'], a: ['b c'] }]);
  assert.deepEqual(evalExpr('urlquery.decode_object("%FF=1&%FE=2")'), [{ '�': ['1', '2'] }]);
  assert.deepEqual(evalExpr('urlquery.decode_object(urlquery.encode_object({"a b": "c+d", "e": ["f g"]}))'), [{ 'a b': ['c+d'], e: ['f g'] }]);
});

test('urlquery.decode_object: semicolon error replaces escape errors, first escape stands', () => {
  assertRegoError(strictErr('urlquery.decode_object("a=1;b=2")'), 'eval_builtin_error', 'urlquery.decode_object: invalid semicolon separator in query');
  assertRegoError(strictErr('urlquery.decode_object("a=%zz&;")'), 'eval_builtin_error', 'urlquery.decode_object: invalid semicolon separator in query');
  assertRegoError(strictErr('urlquery.decode_object(";&a=%zz")'), 'eval_builtin_error', 'urlquery.decode_object: invalid semicolon separator in query');
  assertRegoError(strictErr('urlquery.decode_object("%zz=%yy")'), 'eval_builtin_error', 'urlquery.decode_object: invalid URL escape "%zz"');
  assertRegoError(strictErr('urlquery.decode_object("%41=%zz")'), 'eval_builtin_error', 'urlquery.decode_object: invalid URL escape "%zz"');
  assertRegoError(strictErr('urlquery.decode_object("a=%zz&b=%yy")'), 'eval_builtin_error', 'urlquery.decode_object: invalid URL escape "%zz"');
  assertRegoError(strictErr('urlquery.decode_object("a=%")'), 'eval_builtin_error', 'urlquery.decode_object: invalid URL escape "%"');
});

test('undefined operands stay undefined; output-argument form unifies', () => {
  assert.deepEqual(JSON.parse(run('urlquery.encode(input.missing)', { input: '{}' })), []);
  assert.deepEqual(JSON.parse(run('urlquery.encode_object(input.missing)', { input: '{}' })), []);
  assert.deepEqual(JSON.parse(run('urlquery.encode("a=b+1", x)')).map((r) => r.bindings.x), ['a%3Db%2B1']);
  assert.deepEqual(JSON.parse(run('urlquery.decode_object("a=1", x)')).map((r) => r.bindings.x), [{ a: ['1'] }]);
});
