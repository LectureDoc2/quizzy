/**
 * The rules a participant's name must meet: shared by the server
 * (name-validator.js, which adds the blacklist) and the join page, so that the
 * two cannot disagree. No imports, because the page bundles it.
 */

export const NAME_MIN_LENGTH = 2;

/**
 * The most characters a name may have, counted as a reader counts them (see
 * nameLength()). Room for the longest full names in use: with all its given
 * names and its title, "Karl-Theodor Maria Nikolaus Johann Jacob Philipp Franz
 * Joseph Sylvester Freiherr von und zu Guttenberg" has 102.
 */
export const NAME_MAX_LENGTH = 120;

/**
 * The longest a name may be as it comes in, in UTF-16 code units, before it
 * is normalized: a letter outside the Basic Multilingual Plane takes two, and
 * so may each of its up to four marks. Only keeps a hostile client from
 * making the server normalize a megabyte; no name the rules allow is longer.
 */
const NAME_MAX_RAW_LENGTH = 10 * NAME_MAX_LENGTH;

/** A letter with up to four combining marks. */
const LETTER = String.raw`\p{L}\p{M}{0,4}`;

/**
 * A real name or a matriculation number.
 *
 * A name is letters, each with up to four combining marks (an accent typed as
 * a letter and a separate mark, a vowel sign in Devanagari or Thai), with
 * spaces, hyphens and apostrophes between them. A mark never stands first or
 * on its own, and more than four on one letter are a pile-up, not a name.
 */
export const NAME_PATTERN = new RegExp(
  String.raw`^(${LETTER}(?:${LETTER}|['\- ]){0,${NAME_MAX_LENGTH - 2}}${LETTER}|\p{Nd}{6,16})$`,
  'u'
);

/**
 * How long a name is, as a reader counts it: a letter with its accents or
 * vowel signs is one character, and so is a space, a hyphen or an apostrophe.
 * Counting UTF-16 code units instead would let "Ramanujan" in Latin letters be
 * nearly twice as long as in Devanagari, whose vowel signs are marks.
 *
 * @param {string} name
 * @returns {number}
 */
export function nameLength(name) {
  let length = 0;
  for (const c of name.replace(/\p{M}/gu, '')) length++;
  return length;
}

/**
 * Check a name against the rules, blacklist aside.
 *
 * A refusal carries `code` and `params`, which the page translates (see
 * web/locales/*.json, keys `error.<code>`).
 *
 * @param {unknown} name as typed, or as it came off the wire
 * @returns {{valid: true, name: string} | {valid: false, code: string, params?: object}}
 *   `name` is the one to use: trimmed, and in NFC, so that "José" typed as
 *   "e" and a combining accent is the same name as "José" typed as "é".
 */
export function checkName(name) {
  if (!name || typeof name !== 'string') return { valid: false, code: 'name_required' };
  const tooLong = { valid: false, code: 'name_too_long', params: { max: NAME_MAX_LENGTH } };
  if (name.length > NAME_MAX_RAW_LENGTH) return tooLong;

  const trimmed = name.normalize('NFC').trim();
  const length = nameLength(trimmed);
  if (length < NAME_MIN_LENGTH) {
    return { valid: false, code: 'name_too_short', params: { min: NAME_MIN_LENGTH } };
  }
  if (length > NAME_MAX_LENGTH) return tooLong;
  if (!NAME_PATTERN.test(trimmed)) return { valid: false, code: 'name_invalid_characters' };
  return { valid: true, name: trimmed };
}
