/**
 * Translations for the browser pages.
 *
 * The texts live in web/locales/<tag>.json: flat objects from a dotted key to
 * a string, or -- for text that depends on a number -- to an object of CLDR
 * plural forms ({ "one": ..., "other": ... }) chosen by `params.count`.
 * Placeholders are written {name}.
 *
 * The language is the browser's (navigator.languages), unless the page was
 * opened with ?lang=<tag>. Nothing is stored on the device: the parameter is
 * carried along on the pages' own links instead.
 *
 * This module touches no browser globals when it is imported, so that the
 * unit tests can load it in Node.
 */
import { FALLBACK_LOCALE, LOCALES } from '../locales/index.js';

const PLACEHOLDER = /\{(\w+)\}/g;

/** Exponents as superscripts: 10³⁰⁸. */
const SUPERSCRIPT = {
  0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹',
  '-': '\u207B', '\u2212': '\u207B'
};

/**
 * The first of `requested` that `supported` has, matched exactly or by its
 * primary language subtag ("de-AT" finds "de"), else `fallback`.
 *
 * @param {readonly string[]} requested Language tags, most preferred first.
 * @param {readonly string[]} supported
 * @param {string|null} fallback
 * @returns {string|null}
 */
export function negotiateLocale(requested, supported, fallback) {
  const byLowerCase = new Map(supported.map((tag) => [tag.toLowerCase(), tag]));
  for (const tag of requested) {
    if (typeof tag !== 'string' || tag === '') continue;
    const lower = tag.toLowerCase();
    const match = byLowerCase.get(lower) ?? byLowerCase.get(lower.split('-')[0]);
    if (match) return match;
  }
  return fallback;
}

/**
 * The language a page should use: a supported ?lang= first, then the
 * browser's preferences, then FALLBACK_LOCALE.
 *
 * @param {string} search The page's location.search.
 * @param {readonly string[]|undefined} languages navigator.languages.
 * @param {readonly string[]} [supported]
 * @returns {{locale: string, explicit: boolean}} `explicit` when ?lang= chose it.
 */
export function detectLocale(search, languages, supported = Object.keys(LOCALES)) {
  const requested = new URLSearchParams(search).get('lang');
  if (requested) {
    const locale = negotiateLocale([requested], supported, null);
    if (locale) return { locale, explicit: true };
  }
  return { locale: negotiateLocale(languages || [], supported, FALLBACK_LOCALE), explicit: false };
}

/** Escape text for use inside an HTML template. */
export function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * The translation functions for one language.
 *
 * Numbers in placeholders are formatted for that language, but grouped only
 * from five digits on ('min2'): an estimate of a year should read 1990, not
 * 1.990.
 *
 * @param {{locale: string, explicit?: boolean}} choice As from detectLocale().
 * @param {Record<string, object>} [resources] Resource files by language tag.
 */
export function createI18n({ locale, explicit = false }, resources = LOCALES) {
  const sources = [locale, FALLBACK_LOCALE]
    .filter((tag, i, all) => resources[tag] && all.indexOf(tag) === i)
    .map((tag) => ({ messages: resources[tag], plurals: new Intl.PluralRules(tag) }));
  const numbers = new Intl.NumberFormat(locale, { useGrouping: 'min2' });
  // Up to 10 significant digits: enough to recognise an estimate as typed.
  const powers = new Intl.NumberFormat(locale, { notation: 'scientific', maximumSignificantDigits: 10 });
  const small = new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 });
  const lists = new Intl.ListFormat(locale, { type: 'conjunction' });

  /**
   * A number for a person to read: as the language writes it; from a
   * quadrillion on, or below a millionth, as a power of ten (1.8 × 10³⁰⁸),
   * because 309 digits do not fit on a phone; and below a thousandth with its
   * first three significant digits, which the plain format rounds to 0.
   */
  function formatNumber(value) {
    const size = Math.abs(value);
    if (size === 0 || !Number.isFinite(size)) return numbers.format(value);
    if (size >= 1e15 || size < 1e-6) {
      let mantissa = '';
      let exponent = '';
      for (const { type, value: part } of powers.formatToParts(value)) {
        if (type === 'exponentInteger' || type === 'exponentMinusSign') exponent += part;
        else if (type !== 'exponentSeparator') mantissa += part;
      }
      // No-break spaces: "× 10³⁰⁸" on a line of its own would read as a second number.
      return `${mantissa}\u00A0×\u00A010${[...exponent].map((c) => SUPERSCRIPT[c] ?? c).join('')}`;
    }
    return (size < 1e-3 ? small : numbers).format(value);
  }

  const format = (value) => (typeof value === 'number' ? formatNumber(value) : String(value));
  const find = (key) => sources.find(({ messages }) => Object.hasOwn(messages, key));

  /**
   * The text for `key`, in this language if it has one, else in English,
   * else the key itself -- visibly wrong rather than blank.
   *
   * @param {string} key
   * @param {Record<string, unknown>} [params] Placeholder values; `count`
   *   also selects the plural form.
   */
  function t(key, params = {}) {
    const source = find(key);
    if (!source) return key;
    let text = source.messages[key];
    if (typeof text === 'object' && text !== null) {
      text = text[source.plurals.select(Number(params.count))] ?? text.other;
    }
    return String(text).replace(PLACEHOLDER, (placeholder, name) =>
      Object.hasOwn(params, name) ? format(params[name]) : placeholder
    );
  }

  return {
    locale,
    t,
    /** t(), escaped for an HTML template. */
    html: (key, params) => escapeHtml(t(key, params)),
    has: (key) => find(key) !== undefined,
    formatNumber: format,
    /** "1, 2 and 3", in this language. */
    formatList: (items) => lists.format(items.map(format)),
    /**
     * A link to `path` with `params`, and with ?lang= when that chose this
     * page's language, so that the next page speaks it too.
     */
    pageUrl: (path, params = {}) => {
      const query = new URLSearchParams({ ...params, ...(explicit && { lang: locale }) }).toString();
      return query ? `${path}?${query}` : path;
    }
  };
}

/**
 * Set the document's language and fill every [data-i18n] element -- the
 * static text of a page, <title> included -- through textContent, so that a
 * resource file can never inject markup.
 *
 * @param {ReturnType<typeof createI18n>} i18n
 * @param {Document} [doc]
 */
export function translatePage(i18n, doc = document) {
  doc.documentElement.lang = i18n.locale;
  for (const element of doc.querySelectorAll('[data-i18n]')) {
    element.textContent = i18n.t(element.dataset.i18n);
  }
}
