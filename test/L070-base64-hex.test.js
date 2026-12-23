// L070-base64-hex: base64.encode, .decode, .is_valid, base64url.encode, .encode_no_pad, .decode, hex.encode, .decode
// (DESIGN.md "Leaves"). Expected outcomes match OPA v1.23.0 (v1/topdown/encoding.go over Go's
// encoding/base64, encoding/hex and unicode/utf8).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rego } from '../src/index.js';
import { base64UrlDecode } from '../src/builtins/base64-hex.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXAMPLES = JSON.parse(readFileSync(join(HERE, '..', 'examples', 'L070-base64-hex.json'), 'utf8'));

const run = (query, opts = {}) => rego({ query, ...opts });
const evalExpr = (query, opts = {}) => JSON.parse(run(query, opts)).map((r) => r.expressions[0].value);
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
  if (c.expect.error !== undefined) {
    assert.throws(() => rego(opts), (err) => {
      assert.equal(err.name, 'RegoError');
      assert.equal(err.code, c.expect.error.code);
      assert.ok(err.message.includes(c.expect.error.contains), `${err.message} should contain ${c.expect.error.contains}`);
      return true;
    });
    return;
  }
  const rows = JSON.parse(rego(opts));
  assert.deepEqual(rows.map((r) => r.bindings), c.expect.result);
}

test('all examples/L070-base64-hex.json cases pass (19 OPA conformance cases)', () => {
  assert.equal(EXAMPLES.length, 19);
  for (const c of EXAMPLES) runExampleCase(c);
});

test('base64.encode: UTF-8 bytes, empty, NUL, astral, combining, lone surrogate as U+FFFD', () => {
  assert.deepEqual(evalExpr('base64.encode("")'), ['']);
  assert.deepEqual(evalExpr('base64.encode("hello")'), ['aGVsbG8=']);
  assert.deepEqual(evalExpr('base64.encode("\\u0000a")'), ['AGE=']);
  assert.deepEqual(evalExpr('base64.encode("\\ud83d\\ude00")'), ['8J+YgA==']);
  assert.deepEqual(evalExpr('base64.encode("e\\u0301")'), ['ZcyB']);
  assert.deepEqual(evalExpr('base64.encode("\\ud800")'), ['77+9']);
  assert.deepEqual(evalExpr('base64.encode("\\ud800\\ud800")'), ['77+977+9']);
  assert.deepEqual(evalExpr('base64.encode("subjects?_d")'), ['c3ViamVjdHM/X2Q=']);
});

test('base64.decode: padding required, CR/LF skipped, Go CorruptInputError offsets', () => {
  assert.deepEqual(evalExpr('base64.decode("aGVsbG8=")'), ['hello']);
  assert.deepEqual(evalExpr('base64.decode("aGVs\\nbG8=")'), ['hello']);
  assert.deepEqual(evalExpr('base64.decode("QQ=\\n\\n=")'), ['A']);
  assert.deepEqual(evalExpr('base64.decode("")'), ['']);
  assert.deepEqual(evalExpr('base64.decode("\\r\\n")'), ['']);
  assertRegoError(strictErr('base64.decode("aGVsbG8")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 4');
  assertRegoError(strictErr('base64.decode("aGVs bG8=")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 4');
  assertRegoError(strictErr('base64.decode("QQ=")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 3');
  assertRegoError(strictErr('base64.decode("QQ=Q")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 2');
  assertRegoError(strictErr('base64.decode("QQ=\\n\\nQ")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 4');
  assertRegoError(strictErr('base64.decode("QQ==QQ==")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 4');
  assertRegoError(strictErr('base64.decode("QR\\nS")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 1');
  assertRegoError(strictErr('base64.decode("====")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 0');
  assertRegoError(strictErr('base64.decode("A=AA")'), 'eval_builtin_error', 'base64.decode: illegal base64 data at input byte 1');
});

test('decoded bytes read as Go runes: one U+FFFD per invalid byte', () => {
  assert.deepEqual(evalExpr('count(base64.decode("/w=="))'), [1]);
  assert.deepEqual(evalExpr('count(base64.decode("4oI="))'), [2]);
  assert.deepEqual(evalExpr('count(hex.decode("eda080"))'), [3]);
  assert.deepEqual(evalExpr('count(hex.decode("f4908080"))'), [4]);
  assert.deepEqual(evalExpr('count(hex.decode("e282ac"))'), [1]);
  assert.deepEqual(evalExpr('hex.decode("61ff62")'), ['a�b']);
  assert.deepEqual(evalExpr('base64.decode("77+9") == "\\ufffd"'), [true]);
  assert.deepEqual(evalExpr('count(base64.decode("2E84ZuPUd7zfvCZSNEchVpDEIj6PL7JfLpIqyxVG16k="))'), [30]);
});

test('base64.is_valid: padded standard encoding only, false for non-strings', () => {
  assert.deepEqual(evalExpr('base64.is_valid("aGVsbG8=")'), [true]);
  assert.deepEqual(evalExpr('base64.is_valid("aGVsbG8")'), [false]);
  assert.deepEqual(evalExpr('base64.is_valid("aGVs\\nbG8=")'), [true]);
  assert.deepEqual(evalExpr('base64.is_valid("")'), [true]);
  assert.deepEqual(evalExpr('base64.is_valid(input.v)', { input: '{"v": 1}' }), [false]);
  assert.deepEqual(evalExpr('base64.is_valid(input.v)', { input: '{"v": null}' }), [false]);
  assert.deepEqual(evalExpr('base64.is_valid(input.v)', { input: '{"v": [1]}' }), [false]);
});

test('base64url: padded and unpadded encode; decode pads unless the text ends in =', () => {
  assert.deepEqual(evalExpr('base64url.encode("subjects?_d")'), ['c3ViamVjdHM_X2Q=']);
  assert.deepEqual(evalExpr('base64url.encode_no_pad("hello")'), ['aGVsbG8']);
  assert.deepEqual(evalExpr('base64url.decode("aGVsbG8")'), ['hello']);
  assert.deepEqual(evalExpr('base64url.decode("aGVsbG8=")'), ['hello']);
  assert.deepEqual(evalExpr('base64url.decode("-_8")'), ['��']);
  assertRegoError(strictErr('base64url.decode("c3ViamVjdHM/X2Q=")'), 'eval_builtin_error', 'base64url.decode: illegal base64 data at input byte 11');
  assertRegoError(strictErr('base64url.decode("YWJjZA=")'), 'eval_builtin_error', 'base64url.decode: illegal base64 data at input byte 7');
  assertRegoError(strictErr('base64url.decode("a")'), 'eval_builtin_error', 'base64url.decode: illegal base64url string: a');
  assertRegoError(strictErr('base64url.decode("QQ==\\n")'), 'eval_builtin_error', 'base64url.decode: illegal base64url string: QQ==\n');
  assertRegoError(strictErr('base64url.decode("abcde")'), 'eval_builtin_error', 'base64url.decode: illegal base64url string: abcde');
});

test('hex: lowercase encode; decode pairs, Go invalid-byte and odd-length errors', () => {
  assert.deepEqual(evalExpr('hex.encode("lorem ipsum")'), ['6c6f72656d20697073756d']);
  assert.deepEqual(evalExpr('hex.encode("\\u00e9\\ud83d\\ude00")'), ['c3a9f09f9880']);
  assert.deepEqual(evalExpr('hex.decode("6C6F72656D")'), ['lorem']);
  assert.deepEqual(evalExpr('hex.decode("")'), ['']);
  assertRegoError(strictErr('hex.decode("6g")'), 'eval_builtin_error', "hex.decode: encoding/hex: invalid byte: U+0067 'g'");
  assertRegoError(strictErr('hex.decode("g")'), 'eval_builtin_error', "hex.decode: encoding/hex: invalid byte: U+0067 'g'");
  assertRegoError(strictErr('hex.decode("6\\n")'), 'eval_builtin_error', 'hex.decode: encoding/hex: invalid byte: U+000A');
  assertRegoError(strictErr('hex.decode("6 ")'), 'eval_builtin_error', "hex.decode: encoding/hex: invalid byte: U+0020 ' '");
  assertRegoError(strictErr('hex.decode("6\\u00e9")'), 'eval_builtin_error', "hex.decode: encoding/hex: invalid byte: U+00C3 'Ã'");
  assertRegoError(strictErr('hex.decode("6c6")'), 'eval_builtin_error', 'hex.decode: encoding/hex: odd length hex string');
});

test('operand type errors name operand 1; undefined operands stay undefined', () => {
  assertRegoError(strictErr('base64.encode(input.v)', { input: '{"v": 1}' }), 'eval_type_error', 'base64.encode: operand 1 must be string but got number');
  assertRegoError(strictErr('hex.decode(input.v)', { input: '{"v": true}' }), 'eval_type_error', 'hex.decode: operand 1 must be string but got boolean');
  assertRegoError(strictErr('base64url.decode(input.v)', { input: '{"v": null}' }), 'eval_type_error', 'base64url.decode: operand 1 must be string but got null');
  assert.deepEqual(JSON.parse(run('x := base64.encode(input.missing)', { input: '{}' })), []);
});

test('base64UrlDecode export: bytes padded or not, null on bad input', () => {
  assert.deepEqual(base64UrlDecode('aGVsbG8='), [104, 101, 108, 108, 111]);
  assert.deepEqual(base64UrlDecode('aGVsbG8'), [104, 101, 108, 108, 111]);
  assert.deepEqual(base64UrlDecode('-_8'), [251, 255]);
  assert.equal(base64UrlDecode('a'), null);
  assert.equal(base64UrlDecode('!!!!'), null);
});
