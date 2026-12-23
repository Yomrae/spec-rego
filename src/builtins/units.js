// L080-units: units.parse and units.parse_bytes (DESIGN.md "Leaves"). OPA parses the operand as a
// Kubernetes resource quantity: '"' characters are dropped, a space anywhere is refused, then the
// string splits into an amount (digits, '.', signs and consumed exponents) and a suffix. An
// exponent of more than six digits, or an amount whose value rounded to a 64-bit-mantissa float
// falls outside 2^-100001..2^100000, is "exponent too large"; an unrecognized suffix is reported
// next, and only then a malformed amount. units.parse multiplies by the suffix (decimal powers of
// ten, binary powers of 1024, and milli as the float64 nearest 0.001) and answers the exact
// product rounded half away from zero to ten decimal places: an integer prints plain, anything
// else with exactly ten decimals. units.parse_bytes takes the byte suffixes (either case, an
// optional trailing b) and answers the amount rounded to a 64-bit-mantissa float, multiplied by
// the suffix in that float arithmetic and truncated toward zero to an integer. Errors are OPA's
// eval_builtin_error with its doubled name prefix.

import { num } from '../core/number.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';

const MILLI_NUM = 1152921504606847n;
const MILLI_DEN = 1152921504606846976n;
const TEN10 = 10000000000n;

const DECIMAL = new Map([['K', 3n], ['M', 6n], ['G', 9n], ['T', 12n], ['P', 15n], ['E', 18n]]);
const BINARY = new Map([['Ki', 1n], ['Mi', 2n], ['Gi', 3n], ['Ti', 4n], ['Pi', 5n], ['Ei', 6n]]);
const BYTE_DECIMAL = new Map([['k', 3n], ['m', 6n], ['g', 9n], ['t', 12n], ['p', 15n], ['e', 18n]]);
const BYTE_BINARY = new Map([['ki', 1n], ['mi', 2n], ['gi', 3n], ['ti', 4n], ['pi', 5n], ['ei', 6n]]);

function fail(name, message) {
  throw builtinError(name, `${name}: ${message}`);
}

function utf8Bytes(text) {
  const bytes = [];
  for (const ch of text) {
    let cp = ch.codePointAt(0);
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return bytes;
}

function decodeRune(bytes, i) {
  const b0 = bytes[i];
  if (b0 < 0x80) return [b0, 1];
  const cont = (j) => j < bytes.length && bytes[j] >= 0x80 && bytes[j] <= 0xbf;
  if (b0 >= 0xc2 && b0 <= 0xdf && cont(i + 1)) return [((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f), 2];
  if (b0 >= 0xe0 && b0 <= 0xef && cont(i + 1) && cont(i + 2)) {
    const cp = ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
    if (cp >= 0x800 && !(cp >= 0xd800 && cp <= 0xdfff)) return [cp, 3];
    return [0xfffd, 1];
  }
  if (b0 >= 0xf0 && b0 <= 0xf4 && cont(i + 1) && cont(i + 2) && cont(i + 3)) {
    const cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
    if (cp >= 0x10000 && cp <= 0x10ffff) return [cp, 4];
    return [0xfffd, 1];
  }
  return [0xfffd, 1];
}

function lowerRune(cp) {
  if (cp === 0x130) return 0x69;
  const lowered = String.fromCodePoint(cp).toLowerCase();
  const points = [...lowered];
  return points.length === 1 ? points[0].codePointAt(0) : cp;
}

function goLowerBytes(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    const [cp, size] = decodeRune(bytes, i);
    out.push(...utf8Bytes(String.fromCodePoint(lowerRune(cp))));
    i += size;
  }
  return out;
}

function decodeBytes(bytes) {
  let text = '';
  let i = 0;
  while (i < bytes.length) {
    const [cp, size] = decodeRune(bytes, i);
    text += String.fromCodePoint(cp);
    i += size;
  }
  return text;
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function splitAmount(name, text) {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (isDigit(ch) || ch === '.' || ch === '+' || ch === '-') {
      i++;
      continue;
    }
    if ((ch === 'e' || ch === 'E') && i + 1 < text.length && (isDigit(text[i + 1]) || text[i + 1] === '+' || text[i + 1] === '-')) {
      i++;
      if (text[i] === '+' || text[i] === '-') i++;
      let digits = 0;
      while (i < text.length && isDigit(text[i])) {
        i++;
        digits++;
      }
      if (digits > 6) fail(name, 'exponent too large');
      continue;
    }
    break;
  }
  return [text.slice(0, i), text.slice(i)];
}

const AMOUNT = /^([+-]?)(?:([0-9]+)\.?([0-9]*)|\.([0-9]+))(?:[eE]([+-]?[0-9]+))?$/;

function parseAmount(text) {
  const m = AMOUNT.exec(text);
  if (m === null) return null;
  const frac = m[3] ?? m[4] ?? '';
  const digits = ((m[2] ?? '') + frac).replace(/^0+/, '');
  const exp = m[5] === undefined ? 0 : Number(m[5]);
  return { negative: m[1] === '-', digits, scale: frac.length - exp };
}

function bitLength(n) {
  return n.toString(2).length;
}

function comparePow2(num, den, e) {
  if (e >= 0) {
    const rhs = den << BigInt(e);
    return num < rhs ? -1 : num > rhs ? 1 : 0;
  }
  const lhs = num << BigInt(-e);
  return lhs < den ? -1 : lhs > den ? 1 : 0;
}

function float64Parts(num, den) {
  let e = bitLength(num) - bitLength(den);
  while (comparePow2(num, den, e) < 0) e--;
  while (comparePow2(num, den, e + 1) >= 0) e++;
  const shift = e - 63;
  let q;
  let r;
  let divisor;
  if (shift >= 0) {
    divisor = den << BigInt(shift);
    q = num / divisor;
    r = num % divisor;
  } else {
    const scaled = num << BigInt(-shift);
    divisor = den;
    q = scaled / divisor;
    r = scaled % divisor;
  }
  const twice = r * 2n;
  if (twice > divisor || (twice === divisor && q % 2n === 1n)) q += 1n;
  if (q === 1n << 64n) {
    q >>= 1n;
    e++;
  }
  return [q, e];
}

function amountFraction(amount) {
  const coeff = BigInt(amount.digits);
  if (amount.scale >= 0) return [coeff, 10n ** BigInt(amount.scale)];
  return [coeff * 10n ** BigInt(-amount.scale), 1n];
}

function checkExponent(name, amount) {
  if (amount.digits === '') return;
  const adjExp = amount.digits.length - 1 - amount.scale;
  if (adjExp > 30102 || adjExp < -30104) fail(name, 'exponent too large');
  const [num, den] = amountFraction(amount);
  const [, e] = float64Parts(num, den);
  if (e + 1 > 100000 || e + 1 < -100000) fail(name, 'exponent too large');
}

function suffixDisplay(suffix) {
  const bytes = utf8Bytes(suffix);
  return decodeBytes([bytes[0], ...goLowerBytes(bytes.slice(1))]);
}

function parseMultiplier(name, suffix) {
  if (suffix === '') return [1n, 1n];
  if (suffix === 'm') return [MILLI_NUM, MILLI_DEN];
  let key = null;
  if (/^[\x00-\x7f]*$/.test(suffix)) {
    key = suffix[0].toUpperCase() + suffix.slice(1).toLowerCase();
  }
  if (key !== null && DECIMAL.has(key)) return [10n ** DECIMAL.get(key), 1n];
  if (key !== null && BINARY.has(key)) return [1024n ** BINARY.get(key), 1n];
  fail(name, `unit ${suffixDisplay(suffix)} not recognized`);
}

function byteMultiplier(name, suffix) {
  const lowered = decodeBytes(goLowerBytes(utf8Bytes(suffix)));
  if (lowered === '') return 1n;
  if (BYTE_DECIMAL.has(lowered)) return 10n ** BYTE_DECIMAL.get(lowered);
  if (BYTE_BINARY.has(lowered)) return 1024n ** BYTE_BINARY.get(lowered);
  if (lowered.endsWith('b')) {
    const base = lowered.slice(0, -1);
    if (BYTE_DECIMAL.has(base)) return 10n ** BYTE_DECIMAL.get(base);
    if (BYTE_BINARY.has(base)) return 1024n ** BYTE_BINARY.get(base);
  }
  fail(name, `byte unit ${lowered} not recognized`);
}

function prepare(name, value, byte) {
  operandOf(name, 1, value, 'string');
  const text = value.replaceAll('"', '');
  if (text.includes(' ')) fail(name, 'spaces not allowed in resource strings');
  const [amountText, suffix] = splitAmount(name, text);
  if (amountText === '') fail(name, byte ? 'no byte amount provided' : 'no amount provided');
  const amount = parseAmount(amountText);
  if (amount !== null) checkExponent(name, amount);
  const mult = byte ? [byteMultiplier(name, suffix), 1n] : parseMultiplier(name, suffix);
  if (amount === null) fail(name, byte ? 'could not parse byte amount to a number' : 'could not parse amount to a number');
  return [amount, mult];
}

function valueFraction(amount, mult) {
  const coeff = BigInt(amount.digits);
  let n = coeff * mult[0];
  let d = mult[1];
  if (amount.scale >= 0) d *= 10n ** BigInt(amount.scale);
  else n *= 10n ** BigInt(-amount.scale);
  return [n, d];
}

function parseUnits([value]) {
  const [amount, mult] = prepare('units.parse', value, false);
  if (amount.digits === '') return num('0');
  const [n, d] = valueFraction(amount, mult);
  const sign = amount.negative ? '-' : '';
  if (n % d === 0n) return num(sign + (n / d).toString());
  const scaled = n * TEN10;
  let q = scaled / d;
  if ((scaled % d) * 2n >= d) q += 1n;
  const frac = (q % TEN10).toString().padStart(10, '0');
  return num(`${sign}${(q / TEN10).toString()}.${frac}`);
}

function parseBytes([value]) {
  const [amount, mult] = prepare('units.parse_bytes', value, true);
  if (amount.digits === '') return num('0');
  const [an, ad] = amountFraction(amount);
  const [q1, e1] = float64Parts(an, ad);
  const shift = e1 - 63;
  const pn = q1 * mult[0];
  const [q, e] = shift >= 0 ? float64Parts(pn << BigInt(shift), 1n) : float64Parts(pn, 1n << BigInt(-shift));
  const mag = e >= 63 ? q << BigInt(e - 63) : q >> BigInt(63 - e);
  if (mag === 0n) return num('0');
  return num((amount.negative ? '-' : '') + mag.toString());
}

defineBuiltin('units.parse', { fn: parseUnits });
defineBuiltin('units.parse_bytes', { fn: parseBytes });
