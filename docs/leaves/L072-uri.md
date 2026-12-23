# L072-uri

`uri.parse`, `uri.is_valid` — Go's `net/url` (with `netip.ParseAddr` for bracketed hosts) as OPA v1.23.0
exposes it. Implemented in `src/builtins/uri.js` over the byte helpers in `src/builtins/uri/bytes.js` and
the address reader in `src/builtins/uri/netip.js`. Everything works on the string's UTF-8 bytes, the way
Go does: a decoded component reads back with one U+FFFD per byte of an invalid sequence, and error text
quotes byte slices in Go's `strconv.Quote` form (an escape cut through a multi-byte rune quotes per byte,
e.g. `"%\xe2\x82"`).

## uri.parse

- The fragment is cut at the first `#` before anything else. Control bytes (under 0x20, or 0x7f) are
  rejected in the part before it only, so a control byte inside the fragment is fine. Every error of the
  main parse is `eval_builtin_error` with Go's `parse "<main>": <inner>` text quoting that part; the
  fragment is unescaped last, after the main parse succeeds, and its escape error quotes the whole input.
- The scheme is `[A-Za-z][A-Za-z0-9+.-]*` before a `:`, lowercased (the host keeps its case). A `:` in
  first position is `missing protocol scheme`; a relative reference whose first path segment holds a `:`
  is `first path segment in URL cannot contain colon`.
- The query is cut at the first `?` after the scheme, before the authority is read (`http://a?b@c/` has
  host `a`), and is never validated — `?q=%zz` parses. A rest not starting with `/` under a scheme is
  opaque: only scheme, query and fragment survive (`mailto:user@example.com` reports just the scheme).
- A rest starting with `//` carries an authority. The host after the last `@` is read before the userinfo
  (its error wins); userinfo must fit Go's character set (`net/url: invalid userinfo`, a space included)
  and unescape cleanly on both sides of its first `:`. Userinfo itself is not reported.
- A reg-name host splits its port at the first `:` — `:8:9x` is `invalid port ":8:9x" after host` — then
  one scan rejects, in string order, a bad escape (a byte under 0x80 other than `%25` is an
  `invalid URL escape`) and a raw byte outside Go's host set (`invalid character "^" in host name`; space,
  `^`, `` ` ``, `{`, `|`, `}`, `\` are out, `]`, `<`, `>`, `"` are in, bytes from 0x80 up stand). Ports are
  digit strings of any length (`:99999999999999999999` is fine, `:080` keeps its zeros).
- A bracketed host ends at the last `]`; a `[` anywhere past the first byte is `invalid IP-literal`,
  checked before the missing-`]` and port errors. The port after the `]` is checked before the host
  characters. A `%25` zone is unescaped under the zone rules (an escape must decode to a host-set byte,
  a space or `%`; raw bytes follow the host set), and the decoded address — zone included — is validated
  by `netip.ParseAddr`, whose error text stands verbatim (`invalid host: ParseAddr("::1%"): zone must be
  a non-empty string`, `...: the :: must expand to at least one field of zeros`, the IPv4 field errors,
  and the rest). An IPv4 address in brackets is `invalid IP-literal`.
- The path is unescaped (`%2F` becomes `/`; dot segments are not resolved). `raw_path` is the path as
  written when Go's default escaping of the decoded path differs (`/a%2fb` stays, `/%41` stays), else the
  decoded path (`/a%21b` reports `/a!b`, `/%C3%A9` reports `/é`).
- The result object holds `scheme`, `hostname`, `port`, `path`, `raw_path`, `raw_query` and `fragment`,
  each only when non-empty. Hostname and port come from Go's `splitHostPort` (last `:` when it opens a
  valid optional port, brackets stripped), so a zone ending in `:80` stays inside the hostname.

## uri.is_valid

- `false` for the empty string; otherwise `true` exactly when the parse above succeeds — `#`, `?`, `//`
  and even a lone space are valid, `http://[invalid` is not.
- A non-string operand is an `eval_type_error` (`uri.is_valid: operand 1 must be string but got number`,
  likewise `uri.parse`); an undefined operand leaves the call undefined, and a parse failure outside
  strict mode does the same.
