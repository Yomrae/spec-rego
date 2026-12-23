import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rego } from '../src/index.js';

const run = (query, input) =>
  JSON.parse(rego({ query, strict: true, ...(input === undefined ? {} : { input: JSON.stringify(input) }) }))[0]
    .bindings.x;
const match = (p, d, s) => run('x := glob.match(input.p, input.d, input.s)', { p, d, s });

test('stars respect delimiters and a double star crosses them', () => {
  assert.equal(match('a*b', ['/'], 'axb'), true);
  assert.equal(match('a*b', ['/'], 'a/b'), false);
  assert.equal(match('a**b', ['/'], 'a/b'), true);
  assert.equal(match('***', ['/'], 'a/b'), true);
  assert.equal(match('*.txt', ['.'], 'a.b.txt'), false);
  assert.equal(match('**.txt', ['.'], 'a.b.txt'), true);
  assert.equal(match('a/**/b', ['/'], 'a/b'), false);
  assert.equal(match('a/**/b', ['/'], 'a/x/y/b'), true);
  assert.equal(match('abc', [], 'xabc'), false);
});

test('empty delimiters default to dot and null means none', () => {
  assert.equal(match('*', [], 'a.b'), false);
  assert.equal(match('*', null, 'a.b'), true);
  assert.equal(match('?', [], '.'), false);
  assert.equal(match('a*b', [], 'a/b'), true);
  assert.equal(match('*', ['/'], ''), true);
  assert.equal(match('', [], 'a'), false);
});

test('question mark is one non-delimiter rune, astral runes included', () => {
  assert.equal(match('?', ['/'], '/'), false);
  assert.equal(match('?', [], '😀'), true);
  assert.equal(match('??', [], '😀'), false);
  assert.equal(match('??', [], 'é'), true);
  assert.equal(match('a?c', [], 'ac'), false);
});

test('bracket classes are lists or one range, negated by bang only', () => {
  assert.equal(match('[abc]', [], 'b'), true);
  assert.equal(match('[a-z]', [], 'A'), false);
  assert.equal(match('[!a-z]', [], '1'), true);
  assert.equal(match('[^a]', [], '^'), true);
  assert.equal(match('[ab-c]', [], '-'), true);
  assert.equal(match('[--0]', [], '.'), true);
  assert.equal(match('[a\\-z]', [], 'm'), false);
  assert.equal(match('[\\-a]', [], 'a'), true);
  assert.equal(match('[\\-a]', [], '-'), false);
  assert.equal(match('[/]', ['/'], '/'), true);
  assert.equal(match('[!a]', ['/'], '/'), true);
});

test('braces alternate and backslash quotes the next rune', () => {
  assert.equal(match('{a,{b,c}}', [], 'c'), true);
  assert.equal(match('{}', [], ''), true);
  assert.equal(match('x{a,b}y', [], 'xby'), true);
  assert.equal(match('a\\*b', [], 'a*b'), true);
  assert.equal(match('a\\*b', [], 'axb'), false);
  assert.equal(match('\\a', [], 'a'), true);
  assert.equal(match('{a\\,b,c}', [], 'a,b'), true);
  assert.equal(match('a}b', [], 'a}b'), true);
});

test('bad patterns carry gobwas syntax errors at byte offsets', () => {
  assert.throws(() => match('[a-cx]', [], 'x'), /glob\.match: glob: syntax error at 5: expected close range character/);
  assert.throws(() => match('[z-a]', [], 'm'), /glob\.match: glob: syntax error at 5: range hi character is less than lo/);
  assert.throws(() => match('[]a]', [], 'a'), /glob\.match: glob: syntax error at 2: could not parse range/);
  assert.throws(() => match('[a-]', [], '-'), /glob\.match: glob: syntax error at 4: unexpected end of input/);
  assert.throws(() => match('a\\', [], 'a'), /glob\.match: glob: syntax error at 2: trailing backslash/);
  assert.throws(() => match('{a,b', [], 'a'), /glob\.match: glob: syntax error at 4: unclosed `\{`/);
  assert.throws(() => match('😀[z-a]', [], 'x'), /glob\.match: glob: syntax error at 9: range hi character is less than lo/);
});

test('operand errors name the operand, the delimiters checked element by element', () => {
  assert.throws(() => match(1, [], 'a'), /glob\.match: operand 1 must be string but got number/);
  assert.throws(() => match('a', [], 1), /glob\.match: operand 3 must be string but got number/);
  assert.throws(() => match('a', '/', 'a'), /glob\.match: operand 2 must be one of \{array, null\} but got string/);
  assert.throws(() => match('a', [1], 'a'), /glob\.match: operand 2 must be array of strings but got array containing number/);
  assert.throws(() => match('a', ['ab'], 'a'), /glob\.match: operand 2 must be array of runes but got array containing string/);
  assert.throws(() => match('[', [1], 'a'), /operand 2 must be array of strings/);
  assert.equal(match('*', ['😀'], 'a😀b'), false);
});

test('glob.quote_meta escapes only the seven special runes', () => {
  assert.equal(run('x := glob.quote_meta("a*b?c")'), 'a\\*b\\?c');
  assert.equal(run('x := glob.quote_meta("[a]{b}\\\\c")'), '\\[a\\]\\{b\\}\\\\c');
  assert.equal(run('x := glob.quote_meta("a,b!^$+|()/-.")'), 'a,b!^$+|()/-.');
  assert.equal(run('x := glob.quote_meta("")'), '');
  assert.throws(() => run('x := glob.quote_meta(input.s)', { s: 1 }), /glob\.quote_meta: operand 1 must be string but got number/);
});
