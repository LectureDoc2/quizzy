/**
 * The rules a participant's name must meet: shared by the server
 * (name-validator.js, which adds the blacklist) and the join page, so that the
 * two cannot disagree. No imports, because the page bundles it.
 */

/**
 * A real name or a matriculation number.
 *
 * A name is letters, each with up to four combining marks (an accent typed as
 * a letter and a separate mark, a vowel sign in Devanagari or Thai), with
 * spaces, hyphens and apostrophes between them. A mark never stands first or
 * on its own, and more than four on one letter are a pile-up, not a name.
 */
export const NAME_PATTERN = /^(\p{L}\p{M}{0,4}(?:\p{L}\p{M}{0,4}|['\- ]){0,48}\p{L}\p{M}{0,4}|\p{Nd}{6,16})$/u;
export const NAME_MIN_LENGTH = 2;
export const NAME_MAX_LENGTH = 50;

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

  const trimmed = name.normalize('NFC').trim();
  if (trimmed.length < NAME_MIN_LENGTH) {
    return { valid: false, code: 'name_too_short', params: { min: NAME_MIN_LENGTH } };
  }
  if (trimmed.length > NAME_MAX_LENGTH) {
    return { valid: false, code: 'name_too_long', params: { max: NAME_MAX_LENGTH } };
  }
  if (!NAME_PATTERN.test(trimmed)) return { valid: false, code: 'name_invalid_characters' };
  return { valid: true, name: trimmed };
}
