import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rego } from '../src/index.js';

const run = (query, input) =>
  JSON.parse(rego({ query, strict: true, ...(input === undefined ? {} : { input: JSON.stringify(input) }) }))[0]
    .bindings.x;

test('units.parse scales decimal and binary suffixes exactly', () => {
  assert.equal(run('x := units.parse("1K")'), 1000);
  assert.equal(run('x := units.parse("1.1Ki")'), 1126.4);
  assert.equal(run('x := units.parse("500m")'), 0.5);
  assert.equal(run('x := units.parse("0.0005K")'), 0.5);
  assert.equal(run('x := json.marshal(units.parse("1E"))'), '1000000000000000000');
  assert.equal(run('x := units.parse("-3.5E2m")'), -0.35);
  assert.equal(run('x := json.marshal(units.parse("123456789012345678901234567890K"))'), '123456789012345678901234567890000');
});

test('units.parse rounds half away from zero to ten decimals, integers plain', () => {
  assert.equal(run('x := json.marshal(units.parse("0.1"))'), '0.1000000000');
  assert.equal(run('x := json.marshal(units.parse("1.50K"))'), '1500');
  assert.equal(run('x := json.marshal(units.parse("1.00000000005"))'), '1.0000000001');
  assert.equal(run('x := json.marshal(units.parse("2.5e-10"))'), '0.0000000003');
  assert.equal(run('x := json.marshal(units.parse("-4e-11"))'), '-0.0000000000');
  assert.equal(run('x := json.marshal(units.parse("100.00000000001"))'), '100.0000000000');
});

test('units.parse milli carries the float64 nearest 0.001', () => {
  assert.equal(run('x := json.marshal(units.parse("1e20m"))'), '100000000000000002.0816681712');
  assert.equal(run('x := json.marshal(units.parse("1000m"))'), '1.0000000000');
  assert.equal(run('x := json.marshal(units.parse("1152921504606846976m"))'), '1152921504606847');
});

test('units.parse_bytes truncates the 64-bit float product toward zero', () => {
  assert.equal(run('x := units.parse_bytes("1KB")'), 1000);
  assert.equal(run('x := units.parse_bytes("1.1KiB")'), 1126);
  assert.equal(run('x := units.parse_bytes("1.5")'), 1);
  assert.equal(run('x := units.parse_bytes("-2.5")'), -2);
  assert.equal(run('x := units.parse_bytes("0.001KB")'), 0);
  assert.equal(run('x := units.parse_bytes("0.999999999999999999999KB")'), 1000);
  assert.equal(run('x := json.marshal(units.parse_bytes("1e30m"))'), '1000000000000000000050772079716335616');
  assert.equal(run('x := json.marshal(units.parse_bytes("9007199254740993"))'), '9007199254740993');
});

test('quotes are dropped and suffix case follows OPA', () => {
  assert.equal(run('x := units.parse("\\"1K\\"")'), 1000);
  assert.equal(run('x := units.parse("1\\"K\\"i")'), 1024);
  assert.equal(run('x := units.parse_bytes("8kb")'), 8000);
  assert.equal(run('x := units.parse_bytes("2Mi")'), 2097152);
  assert.throws(() => run('x := units.parse("1KB")'), /units\.parse: units\.parse: unit Kb not recognized/);
  assert.throws(() => run('x := units.parse_bytes("1B")'), /units\.parse_bytes: units\.parse_bytes: byte unit b not recognized/);
});

test('amount grammar and error precedence match OPA', () => {
  assert.equal(run('x := units.parse("5.K")'), 5000);
  assert.equal(run('x := units.parse("1e3e")'), 1000000000000000000000);
  assert.throws(() => run('x := units.parse("")'), /units\.parse: units\.parse: no amount provided/);
  assert.throws(() => run('x := units.parse_bytes("GB")'), /units\.parse_bytes: units\.parse_bytes: no byte amount provided/);
  assert.throws(() => run('x := units.parse("1..2XB")'), /unit Xb not recognized/);
  assert.throws(() => run('x := units.parse("1..2")'), /could not parse amount to a number/);
  assert.throws(() => run('x := units.parse_bytes(".5.2")'), /could not parse byte amount to a number/);
  assert.throws(() => run('x := units.parse("100 k")'), /spaces not allowed in resource strings/);
  assert.throws(() => run('x := units.parse("1\\tK")'), /unit \tk not recognized/);
});

test('exponent limits: six digits, then the 64-bit float range', () => {
  assert.throws(() => run('x := units.parse("1e9999999")'), /exponent too large/);
  assert.throws(() => run('x := units.parse("1e0030000")'), /exponent too large/);
  assert.throws(() => run('x := units.parse("1e30103")'), /exponent too large/);
  assert.throws(() => run('x := units.parse("1e-30104")'), /exponent too large/);
  assert.throws(() => run('x := units.parse("1e999999XB")'), /exponent too large/);
  assert.equal(run('x := units.parse("0e999999")'), 0);
  assert.equal(run('x := units.parse("9e-30104")'), 0);
  assert.equal(run('x := units.parse("1e30102") > 0'), true);
});

test('a non-string operand is the eval_type_error, undefined stays undefined', () => {
  assert.throws(() => run('x := units.parse(input)', 5), /units\.parse: operand 1 must be string but got number/);
  assert.throws(() => run('x := units.parse_bytes(input)', true), /units\.parse_bytes: operand 1 must be string but got boolean/);
  assert.equal(rego({ query: 'x := units.parse(input.missing)', input: '{}', strict: true }), '[]');
});
