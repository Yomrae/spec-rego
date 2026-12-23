# L071-urlquery

`urlquery.encode`, `urlquery.decode`, `urlquery.encode_object`, `urlquery.decode_object` — Go's `net/url`
as OPA v1.23.0 exposes it (`v1/topdown/encoding.go`). Implemented in `src/builtins/urlquery.js`.

## encode / decode

- `encode` is `url.QueryEscape` over the string's UTF-8 bytes (a lone surrogate reads as U+FFFD):
  `[A-Za-z0-9-_.~]` stand, a space becomes `+`, every other byte is `%XX` in uppercase hex.
- `decode` is `url.QueryUnescape`: `+` becomes a space and `%XX` (either hex case) a byte. The resulting
  bytes read back as UTF-8 the way Go ranges over a string — one U+FFFD per byte of an invalid sequence,
  so `%FF` is one U+FFFD and `%ED%A0%80` three. A bad escape is an `eval_builtin_error`:
  `urlquery.decode: invalid URL escape "<bytes>"`, where `<bytes>` is the offending slice from `%` (up to
  three bytes) in Go's `strconv.Quote` form — `"%zz"`, `"%"`, `"%%4"`, `"%\\x011"`, and for a slice that
  cuts a multi-byte rune, per-byte escapes such as `"%\\xe2\\x82"`.
- A non-string operand is an `eval_type_error`: `urlquery.encode: operand 1 must be string but got
  number` (likewise for the other three).

## encode_object

- The operand must be an object. Each key stringifies: a string key as itself, any other key as its
  compact JSON text the way Go's `encoding/json` writes it (HTML-unsafe `<`, `>`, `&`, U+2028 and U+2029
  escaped as `\u00XX`; numbers keep their written text, so `1e2` and `1.50` stay as written; a set is a
  JSON array in set order; a nested object's keys stringify the same way). Keys are stringified in
  compare order and a later key that stringifies the same replaces the earlier entry whole — its value
  is never validated.
- A surviving value must be a string, an array of strings, or a set of strings; anything else is an
  `eval_type_error`: `urlquery.encode_object: operand 1 values must be string, array[string], or
  set[string]`. An empty array or set contributes no pair.
- Pairs are written in stringified-key order (`url.Values.Encode`): each value of an array repeats the
  key in array order, a set's values in set order; key and value are QueryEscaped and joined with `&`.

## decode_object

- `url.ParseQuery`: the text splits on `&`, empty parts are skipped, and each part splits at its first
  `=` (no `=` means an empty value). Key and value are QueryUnescaped; values gather per key in order
  into an array, so `a=1&a` gives `{"a": ["1", ""]}` and the empty string gives `{}`.
- A part containing `;` fails with `invalid semicolon separator in query`, and that error replaces any
  escape error wherever it occurred; among escape errors the first one (key before value within a part)
  stands. Both are `eval_builtin_error` under `urlquery.decode_object: `.
- Decoded keys and values follow the same Go-rune reading as `decode`, so distinct invalid byte
  sequences that read as the same U+FFFD string gather under one key.

## Verification

Probed against OPA v1.23.0 with `--strict-builtin-errors` (escapes, invalid UTF-8, error quoting,
key stringification and collisions, semicolon precedence, operand errors) and differential-tested:
1,311 cases (all 256 single-byte decodes, byte pairs, Unicode block edges for the Quote printable set,
fuzzed strings, query texts and objects) match OPA exactly in value, error code and message. The 11
public examples in `examples/L071-urlquery.json` pass; see `test/L071-urlquery.test.js`.
