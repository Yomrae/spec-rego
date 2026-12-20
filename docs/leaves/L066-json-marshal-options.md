# L066-json-marshal-options: json.marshal_with_options

`json.marshal_with_options(x, opts)` writes `x` as `json.marshal` does (L065: Go's `encoding/json`, compact,
a number as its own text, a set as an array in compare order, object keys turned into strings and sorted as
strings), unless the options ask for Go's `MarshalIndent` form. In that form each member or element stands
on its own line, every line after the first opens with the prefix and one indent per nesting level, an
object's colon is followed by a space, and empty arrays and objects stay `[]` and `{}`. The first line opens
with the prefix too, so a scalar or an empty collection under a prefix is the prefix and then its compact
text: `json.marshal_with_options(42, {"prefix": "P"})` is `"P42"`.

The options object may hold `"prefix"` and `"indent"` (strings) and `"pretty"` (a boolean). Pretty printing
is on when `"pretty"` is true, and also when `"pretty"` is absent but `"prefix"` or `"indent"` is present,
even as the empty string; `"pretty": false` turns it off whatever else is present. The indent defaults to a
tab and the prefix to nothing, so `{"pretty": true}` and `{"prefix": "P"}` both indent with tabs, while
`{}` and `{"pretty": false}` write compactly. The module also exports `marshalWithOptions(value, opts)`,
the same text, for the leaves built on it.

The options are read in compare order of their keys, and the first fault in that order is the error, always
`eval_type_error`. A non-object options operand is `operand 2 must be object but got <type>`. A key that is
not a string is `operand 2 failed to stringify key <key> at index <i>: operand <i> must be string but got
<type>`, with the key in its Rego text and `<i>` its position in compare order. A `"prefix"` or `"indent"`
that is not a string is `operand 2 key "<key>" failed cast to string: operand <i> must be string but got
<type>`, and a `"pretty"` that is not a boolean is `operand 2 key "pretty" failed cast to bool`. Any other
string key is `operand 2 object contained unknown key "<key>"`, the key Go-quoted. The value operand itself
never faults: every Rego value marshals.
