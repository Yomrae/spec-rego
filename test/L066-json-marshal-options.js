// L066-json-marshal-options: json.marshal_with_options (DESIGN.md "Leaves"). Expected outcomes are OPA
// v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query, extra = {}) => rego({ query, ...extra });
const bound = (query, extra = {}) => JSON.parse(run(query, extra)).map((row) => row.bindings?.x);
const strictErr = (query, extra = {}) => {
  try {
    rego({ query, strict: true, ...extra });
  } catch (err) {
    return err;
  }
  throw new Error('expected a strict error');
};

test('json.marshal_with_options with no options writes compactly, as json.marshal does', () => {
  assert.deepEqual(bound('x := json.marshal_with_options([1, {"a": 2}], {})'), ['[1,{"a":2}]']);
  assert.deepEqual(bound('x := json.marshal_with_options([1234500000 + 67890, 1e6 * 2, 1e109 / 1e100], {})'),
    ['[1234567890,2000000,1000000000]']);
  assert.deepEqual(bound('x := json.marshal_with_options("<>&", {})'), ['"\\u003c\\u003e\\u0026"']);
  assert.deepEqual(bound('x := json.marshal_with_options([1], {"pretty": false})'), ['[1]']);
});

test('pretty true indents with tabs, one member or element per line', () => {
  assert.deepEqual(bound('x := json.marshal_with_options([1, 2], {"pretty": true})'), ['[\n\t1,\n\t2\n]']);
  assert.deepEqual(bound('x := json.marshal_with_options({"a": [1, 2], "b": {}}, {"pretty": true})'),
    ['{\n\t"a": [\n\t\t1,\n\t\t2\n\t],\n\t"b": {}\n}']);
  assert.deepEqual(bound('x := json.marshal_with_options([], {"pretty": true})'), ['[]']);
  assert.deepEqual(bound('x := json.marshal_with_options({}, {"pretty": true})'), ['{}']);
  assert.deepEqual(bound('x := json.marshal_with_options(1, {"pretty": true})'), ['1']);
  assert.deepEqual(bound('x := json.marshal_with_options([[[]]], {"pretty": true})'),
    ['[\n\t[\n\t\t[]\n\t]\n]']);
});

test('an indent or a prefix alone turns pretty printing on, and pretty false turns it off', () => {
  assert.deepEqual(bound('x := json.marshal_with_options([1, [2]], {"indent": "  "})'),
    ['[\n  1,\n  [\n    2\n  ]\n]']);
  assert.deepEqual(bound('x := json.marshal_with_options([1], {"indent": ""})'), ['[\n1\n]']);
  assert.deepEqual(bound('x := json.marshal_with_options([1], {"prefix": ""})'), ['[\n\t1\n]']);
  assert.deepEqual(bound('x := json.marshal_with_options([1, 2], {"pretty": false, "prefix": "NO!", "indent": "BAD!"})'),
    ['[1,2]']);
  assert.deepEqual(bound('x := json.marshal_with_options(42, {"pretty": false, "prefix": "P"})'), ['42']);
});

test('the prefix opens every line, the first included', () => {
  assert.deepEqual(bound('x := json.marshal_with_options([1, [2]], {"prefix": "P "})'),
    ['P [\nP \t1,\nP \t[\nP \t\t2\nP \t]\nP ]']);
  assert.deepEqual(bound('x := json.marshal_with_options({"a": [1, 2]}, {"prefix": ">>", "indent": ".."})'),
    ['>>{\n>>.."a": [\n>>....1,\n>>....2\n>>..]\n>>}']);
  assert.deepEqual(bound('x := json.marshal_with_options(42, {"prefix": "P"})'), ['P42']);
  assert.deepEqual(bound('x := json.marshal_with_options([], {"indent": "    ", "prefix": "---"})'), ['---[]']);
  assert.deepEqual(bound('x := json.marshal_with_options("hi", {"prefix": "P", "pretty": true})'), ['P"hi"']);
});

test('pretty printing keeps json.marshal key conversion, number text and escaping', () => {
  assert.deepEqual(bound('x := json.marshal_with_options({1: "a", [1, 2]: "b", true: "c"}, {"pretty": true})'),
    ['{\n\t"1": "a",\n\t"[1,2]": "b",\n\t"true": "c"\n}']);
  assert.deepEqual(bound('x := json.marshal_with_options({{"a": 1}: 1}, {"pretty": true})'),
    ['{\n\t"{\\"a\\":1}": 1\n}']);
  assert.deepEqual(bound('x := json.marshal_with_options({1: "a", "1": "b"}, {"pretty": true})'),
    ['{\n\t"1": "b"\n}']);
  assert.deepEqual(bound('x := json.marshal_with_options([1.50, 1e2, -0], {"pretty": true})'),
    ['[\n\t1.50,\n\t1e2,\n\t-0\n]']);
  assert.deepEqual(bound('x := json.marshal_with_options({"<a>": "<b>&"}, {"pretty": true})'),
    ['{\n\t"\\u003ca\\u003e": "\\u003cb\\u003e\\u0026"\n}']);
  assert.deepEqual(bound('x := json.marshal_with_options({3, 1, 2}, {"pretty": true})'),
    ['[\n\t1,\n\t2,\n\t3\n]']);
});

test('an unknown options key is an eval_type_error naming the first such key in compare order', () => {
  const err = strictErr('x := json.marshal_with_options([], {"indent": "    ", "include_winning_lottery_numbers": true})');
  assert.equal(err.code, 'eval_type_error');
  assert.equal(err.message,
    'json.marshal_with_options: operand 2 object contained unknown key "include_winning_lottery_numbers"');
  const ordered = strictErr('x := json.marshal_with_options(input.v, input.o)',
    { input: '{"v":[],"o":{"zzz":1,"aaa":2}}' });
  assert.equal(ordered.message, 'json.marshal_with_options: operand 2 object contained unknown key "aaa"');
  assert.deepEqual(bound('x := json.marshal_with_options([], {"foo": 1})'), []);
});

test('options faults are reported in compare order of the keys, with the key index in cast errors', () => {
  const notObject = strictErr('x := json.marshal_with_options(input.v, input.o)', { input: '{"v":[],"o":"x"}' });
  assert.equal(notObject.message, 'json.marshal_with_options: operand 2 must be object but got string');
  const indent = strictErr('x := json.marshal_with_options(input.v, input.o)', { input: '{"v":[],"o":{"indent":1}}' });
  assert.equal(indent.message,
    'json.marshal_with_options: operand 2 key "indent" failed cast to string: operand 0 must be string but got number');
  const prefix = strictErr('x := json.marshal_with_options(input.v, input.o)',
    { input: '{"v":[],"o":{"indent":"  ","prefix":2}}' });
  assert.equal(prefix.message,
    'json.marshal_with_options: operand 2 key "prefix" failed cast to string: operand 1 must be string but got number');
  const pretty = strictErr('x := json.marshal_with_options(input.v, input.o)', { input: '{"v":[],"o":{"pretty":1}}' });
  assert.equal(pretty.message, 'json.marshal_with_options: operand 2 key "pretty" failed cast to bool');
  const unknownFirst = strictErr('x := json.marshal_with_options(input.v, input.o)',
    { input: '{"v":[],"o":{"foo":1,"indent":2}}' });
  assert.equal(unknownFirst.message, 'json.marshal_with_options: operand 2 object contained unknown key "foo"');
  const indentFirst = strictErr('x := json.marshal_with_options(input.v, input.o)',
    { input: '{"v":[],"o":{"zzz":1,"indent":2}}' });
  assert.equal(indentFirst.message,
    'json.marshal_with_options: operand 2 key "indent" failed cast to string: operand 0 must be string but got number');
});

test('a non-string options key fails to stringify, at its compare-order index', () => {
  const modules = ['package test\n\nid(x) := x\n'];
  const err = strictErr('x := json.marshal_with_options([], data.test.id({[1]: 2, "indent": "  "}))', { modules });
  assert.equal(err.code, 'eval_type_error');
  assert.equal(err.message,
    'json.marshal_with_options: operand 2 failed to stringify key [1] at index 1: operand 1 must be string but got array');
  const num = strictErr('x := json.marshal_with_options([], data.test.id({1.50: 2}))', { modules });
  assert.equal(num.message,
    'json.marshal_with_options: operand 2 failed to stringify key 1.50 at index 0: operand 0 must be string but got number');
});

test('deep nesting, the output argument form, and undefined operands', () => {
  let deep = '1';
  for (let i = 0; i < 150; i += 1) deep = '[' + deep + ']';
  const [pretty] = bound('x := json.marshal_with_options(' + deep + ', {"indent": " "})');
  assert.equal(pretty.split('\n').length, 301);
  assert.deepEqual(bound('x := json.marshal_with_options(' + deep + ', {})'), [deep]);
  assert.deepEqual(bound('json.marshal_with_options([1], {"pretty": true}, x)'), ['[\n\t1\n]']);
  assert.deepEqual(bound('json.marshal_with_options([1], {}, "[2]")'), []);
  assert.deepEqual(bound('x := json.marshal_with_options(data.nope, {"pretty": true})'), []);
  assert.deepEqual(bound('x := json.marshal_with_options([], data.nope)'), []);
});
