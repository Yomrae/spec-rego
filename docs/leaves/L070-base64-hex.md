# L070-base64-hex: `base64.encode`, `.decode`, `.is_valid`, `base64url.encode`, `.encode_no_pad`, `.decode`, `hex.encode`, `.decode`

Implements the eight encoding builtins of DESIGN.md "Leaves", matching OPA v1.23.0
(`v1/topdown/encoding.go` over Go's `encoding/base64`, `encoding/hex`, and `unicode/utf8`), and
exports `base64UrlDecode(text)` for L088-jwt-decode.

## Semantics

- **Bytes in strings.** Encoding reads the operand string's UTF-8 bytes; a lone surrogate encodes
  as U+FFFD. Decoding turns bytes back into a string the way Go ranges over it
  (`utf8.DecodeRune`): a valid sequence yields its code point, and an invalid byte — a stray
  continuation, an overlong form, a surrogate's bytes (`ED A0`…), a value past U+10FFFF, or a
  truncated sequence — yields one U+FFFD and consumes exactly one byte. So `count` of a decoded
  string is Go's rune count, and a decoded `EF BF BD` equals the literal `"\ufffd"`. Because
  DESIGN.md keeps string values well-formed, re-encoding a string that was decoded from invalid
  UTF-8 encodes the U+FFFDs, where OPA would re-encode the original bytes.
- **Operand checks.** Every builtin but `base64.is_valid` requires operand 1 to be a string
  (`<name>: operand 1 must be string but got <type>`, `eval_type_error`). `base64.is_valid`
  answers `false` for a non-string operand instead of raising.
- **`base64.encode` / `base64url.encode` / `base64url.encode_no_pad`** use Go's `StdEncoding`,
  `URLEncoding` (padded), and `RawURLEncoding` (no padding).
- **`base64.decode`** is Go's padded standard decode. CR and LF are skipped anywhere, including
  between the two padding `=`s; every other byte must be in the alphabet or be the final
  quantum's padding. Failures are `eval_builtin_error`
  `base64.decode: illegal base64 data at input byte N` with Go's `CorruptInputError` offset N:
  - an invalid byte: its own index;
  - a `=` opening a quantum or in its second place: its index;
  - a quantum of two characters whose second `=` is missing: the input length when only CR/LF
    follows, else one before the first non-CR/LF byte;
  - any byte after a padded final quantum (past skipped CR/LF): its index;
  - an unpadded final quantum of j characters (1–3): input length − j.
- **`base64.is_valid`** is whether that padded standard decode succeeds (so unpadded text and
  text with spaces are invalid; text with CR/LF can be valid).
- **`base64url.decode`** first pads a text that does not end in `=`: a byte length of 2 mod 4
  gains `==`, 3 mod 4 gains `=`, and 1 mod 4 fails with
  `base64url.decode: illegal base64url string: <text>` (the text verbatim). The padded URL
  decode then applies the same rules and offsets as `base64.decode`, with `-` and `_` in place
  of `+` and `/` (a `+` or `/` is an invalid byte at its index).
- **`hex.encode`** writes lowercase hex of the UTF-8 bytes. **`hex.decode`** reads byte pairs
  (either case) and fails with Go's errors: `hex.decode: encoding/hex: invalid byte: U+XXXX`
  for the first invalid byte in pair order — a trailing odd byte is checked before the length
  error — with the byte quoted as `'c'` when Go prints it (ASCII printable, or Latin-1
  printable except the soft hyphen U+00AD), and `hex.decode: encoding/hex: odd length hex
  string` when every byte is a hex digit but the count is odd. The reported byte is a byte of
  the input's UTF-8 encoding, so `hex.decode("6é")` reports `U+00C3 'Ã'`.
- **`base64UrlDecode(text)`** returns the decoded bytes as an array of numbers, accepting
  padded or unpadded text under the `base64url.decode` rules, or `null` when the text does not
  decode.
