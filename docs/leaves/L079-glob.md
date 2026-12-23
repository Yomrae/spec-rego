# L079-glob: `glob.match`, `glob.quote_meta`

Implements the two glob builtins of DESIGN.md "Leaves", matching OPA v1.23.0
(`v1/topdown/glob.go` over gobwas/glob). The pattern is parsed into a small tree
and matched with an NFA over the string's code points, so a match is always a
full match and astral runes count once.

## Semantics

- **Operands.** `glob.match(pattern, delimiters, match)` checks operand 1
  (string), then operand 2, then operand 3 (string), and only then compiles
  the pattern, so a type error always beats a syntax error. Operand 2 is an
  array of delimiter strings or `null`: `null` means no delimiters, an empty
  array means OPA's default `.`, and every element must be a string of exactly
  one rune, checked element by element (`array of strings`, then
  `array of runes`, in OPA's words).
- **Stars and single.** `*` spans any run of non-delimiter runes; two or more
  stars in a row (`**`, `***`, …) span any run at all. `?` is exactly one
  non-delimiter rune. With no delimiters both match every rune.
- **Classes.** `[…]` matches one rune it names, delimiters included, and
  `[!…]` one rune it does not; `^` is an ordinary rune. The second rune
  decides the shape: `-` makes the whole class one lo-hi range whose hi rune
  is raw (so `[a-]` takes `]` as the hi rune and then runs out of input),
  anything else makes a list of runes in which `-` is ordinary and a backslash
  quotes the next rune. Hence `[ab-c]` is the list `a b - c`, `[a-cx]` is a
  syntax error, and `[\-a]` is the range `\` to `a`.
- **Braces and escapes.** `{a,b}` alternates, nesting freely; `{}` matches
  the empty string and a lone `,` or `}` outside braces is plain text. A
  backslash quotes the next rune anywhere, so `\a` is the text `a`.
- **Syntax errors** are gobwas's `glob: syntax error at <byte>: <message>`
  under `glob.match:`, as `eval_builtin_error`. The byte is the UTF-8 offset
  just past the offending rune, or the pattern's byte length at the end of
  input. The messages are `unexpected end of input`, `could not parse range`
  (a `]` where the first class rune belongs), `expected close range
  character`, `range hi character is less than lo`, `trailing backslash`
  (outside a class; inside one it is `unexpected end of input`), and
  `` unclosed `{` ``.
- **`glob.quote_meta`** backslash-escapes exactly the seven special runes
  `* ? [ ] { } \` and leaves everything else, commas included, untouched.

## Verification

- All 46 public examples of `examples/L079-glob.json` pass through
  `tools/run.mjs`.
- 349 probe cases against OPA v1.23.0 (`--strict-builtin-errors`) covering
  stars, delimiters (including the `[]` default and `null`), classes and
  their error offsets, braces, escapes, operand errors and `quote_meta`
  agree exactly, values and error code/message alike; 170 further randomized
  pattern/string pairs agree as well.
- `test/L079-glob.test.js` pins the semantics above.
