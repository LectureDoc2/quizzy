/**
 * The values a hostile or merely unlucky student can send, in one place, so
 * that every field they control is tried with the same list.
 *
 * Over the wire, a value arrives as JSON.parse() makes it: NaN cannot be sent
 * at all, but `1e999` parses to Infinity and `-0` to -0. So the numbers below
 * include what JSON cannot carry: the room code is reached by direct calls too,
 * and a server-side caller must not be trusted either. RAW_NUMBER_LITERALS
 * holds what only a raw frame can carry.
 */

/** Finite numbers at the edges of the range, and the ones that are not finite. */
export const EXTREME_NUMBERS = Object.freeze([
  0, -0,
  Number.MIN_VALUE, -Number.MIN_VALUE,
  Number.EPSILON, -Number.EPSILON,
  1e-300, -1e-300,
  0.1 + 0.2,
  Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, -Number.MAX_SAFE_INTEGER, -(Number.MAX_SAFE_INTEGER + 1),
  2 ** 31, -(2 ** 31), 2 ** 53 + 2,
  1e21, // where Number#toString switches to exponent notation
  1e308, -1e308,
  Number.MAX_VALUE, -Number.MAX_VALUE,
  NaN, Infinity, -Infinity
]);

export const FINITE_EXTREME_NUMBERS = Object.freeze(EXTREME_NUMBERS.filter(Number.isFinite));

/** Number literals as they appear in a raw frame, and what JSON.parse makes of them. */
export const RAW_NUMBER_LITERALS = Object.freeze([
  '1e999', '-1e999', '-0', '1e-400', '-1e-400', '0e0', '1E+2',
  '179769313486231570814527423731704356798070567525844996598917476803157260780028538760589558632766878171540458953514382464234321326889464182768467546703537516986049910576551282076245490090389328944075868508455133942304583236903222948165808559332123348274797826204144723168738177180919299881250404026184124858368'
]);

/** Strings at the edges of what a text field can hold. */
export const EXTREME_STRINGS = Object.freeze([
  '', ' ', '   ', '\t\n\r', '\u00A0', '\u200B', '\uFEFF', '\u2028\u2029', '\u3000',
  '\u0000', 'a\u0000b', '\u0007', '\u001B[31m', '\u007F', '\u0085',
  '\uD800', '\uDC00', 'a\uDFFFb', '\uDBFF\uDFFF', // lone and paired surrogates
  '\uD83D\uDE00', '\uD83D\uDC69\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC66', '\uD83C\uDDE9\uD83C\uDDEA', 'e\u0301', '\u00E9', 'Z\u0351\u0352\u0353\u0354\u0355\u0356', // emoji, ZWJ, flag, NFD, NFC, Zalgo
  '\u202Eevil', '\u2066x\u2069', // bidi overrides
  '\uFDFA', '\u3392', '\uFB03', '\u00DF', '\u0130', '\u0131', // NFKC- and case-expanding
  '__proto__', 'constructor', 'toString', 'hasOwnProperty',
  '<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', '&amp;', '${1}', '{{1}}',
  '=1+1', '+1', '-1', '@SUM(A1)', '\t=1', // spreadsheet formulas
  '0', '-0', 'NaN', 'Infinity', '1e999', 'null', 'true', '[]', '{}',
  'x'.repeat(10_000), ' '.repeat(10_000), '\u0301'.repeat(1000)
]);

/** JSON values that are not what a field expects. */
export const EXTREME_JSON = Object.freeze([
  undefined, null, true, false, 0, -1, 1.5, '', 'x', '1',
  [], [null], [[]], [0, [1]], {}, { length: 3 }, { 0: 0, length: 1 },
  { __proto__: null }, JSON.parse('{"__proto__": {"polluted": true}}'),
  { toString: 'x', valueOf: 'y' },
  Array.from({ length: 10_000 }, (_, i) => i),
  JSON.parse('['.repeat(500) + ']'.repeat(500))
]);

/**
 * Every number in `value`, however deep, that is not finite: what JSON would
 * silently turn into null on its way to the presenter or the export.
 */
export function nonFiniteNumbers(value, path = '$', found = []) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) found.push(`${path} = ${value}`);
  } else if (value instanceof Map) {
    for (const [key, entry] of value) nonFiniteNumbers(entry, `${path}.get(${key})`, found);
  } else if (Array.isArray(value)) {
    value.forEach((entry, i) => nonFiniteNumbers(entry, `${path}[${i}]`, found));
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) nonFiniteNumbers(entry, `${path}.${key}`, found);
  }
  return found;
}

/** A readable label for a value in a test name. */
export function label(value) {
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
  if (typeof value === 'string') {
    const shown = value.length > 24 ? `${value.slice(0, 12)}\u2026(${value.length})` : value;
    return JSON.stringify(shown).replace(/[\u0000-\u001F\u007F-\uFFFF]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  }
  if (value === undefined) return 'undefined';
  if (Array.isArray(value) && value.length > 4) return `array(${value.length})`;
  try {
    const json = JSON.stringify(value);
    return json.length > 30 ? `${json.slice(0, 27)}...` : json;
  } catch {
    return String(value);
  }
}
