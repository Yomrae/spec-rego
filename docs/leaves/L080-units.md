# L080-units — units.parse, units.parse_bytes

OPA parses the operand as a Kubernetes resource quantity. The shared front end:

1. Every `"` character is dropped (`"1K"`, `1"K"i` both parse).
2. A space (U+0020 only; tab and newline fall into the suffix) anywhere is
   `spaces not allowed in resource strings`.
3. The amount is scanned greedily: digits, `.`, `+`, `-`, and an exponent
   `e`/`E` whenever the next character is a digit or a sign (the exponent's
   sign and digits are consumed, then scanning continues, so `1e3e3` is one
   malformed amount while `1ee3` leaves suffix `ee3`). An exponent with more
   than six digits is `exponent too large` at once. An empty amount is
   `no amount provided` / `no byte amount provided`.
4. A well-formed amount whose value, rounded to a 64-bit-mantissa float,
   falls outside `[2^-100001, 2^100000)` is `exponent too large` (so
   `1e30102` and `9e-30104` pass, `1e30103` and `1e-30104` fail; zero always
   passes). This precedes the suffix check; a malformed amount does not:
   `1..2XB` reports the unit, `1..2` reports the amount.
5. The suffix is canonicalized; failure is `unit <suffix> not recognized`
   (parse: first byte kept, the rest Go-lowercased, invalid UTF-8 bytes
   becoming U+FFFD) or `byte unit <lowercased suffix> not recognized`.

All errors are `eval_builtin_error` with OPA's doubled prefix
(`units.parse: units.parse: ...`); a non-string operand is the
`eval_type_error` `units.parse: operand 1 must be string but got <type>`.

## units.parse

Suffixes: `` (×1), `m` (milli), `K M G T P E` (×10^3 … ×10^18, either case
for the letter) and `Ki Mi Gi Ti Pi Ei` (×1024^1 … ×1024^6, any case). `m`
is milli only as the exact lowercase single letter; `M` is mega, and `mi`
is `Mi`. The milli multiplier is the float64 nearest 0.001
(1152921504606847/2^60), so `1e20m` is `100000000000000002.0816681712`, not
10^17. The exact product is rounded half away from zero to ten decimal
places: an integer prints plain (`1.50K` → `1500`), anything else with
exactly ten decimals (`0.1` → `0.1000000000`, `100.00000000001` →
`100.0000000000`, `-4e-11` → `-0.0000000000`).

## units.parse_bytes

Suffixes, after Go-lowercasing (so the Kelvin sign counts as `k`): ``,
`k m g t p e` (×1000^1 … ×1000^6; here `m` is mega), `ki mi gi ti pi ei`
(×1024^1 … ×1024^6), each optionally followed by `b` — but a bare `b` is
not a unit. The amount is rounded to a 64-bit-mantissa float
(nearest-even), multiplied by the suffix in that float arithmetic, and
truncated toward zero: `0.001KB` is 0 (the float amount is just under
0.001), `0.999999999999999999999KB` is 1000, `1e30m` is
1000000000000000000050772079716335616.

Verified against OPA v1.23.0 (`--strict-builtin-errors`): all 155 public
examples, plus 852 differential cases (probe set, two fuzz rounds, input
operands) matching on value text, error code and error message.
