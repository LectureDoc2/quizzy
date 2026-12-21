/**
 * Text with formulas, as written in LaTeX, and the same text as the content of
 * a JSON string -- for the "Prepare formulas" tool on the documentation page
 * (web/js/quiz-tools.js).
 *
 * Writing the JSON form is trivial: JSON.stringify. Reading it is where authors
 * get hurt. LaTeX commands start with a backslash, and so do JSON escapes, so a
 * formula copied from a LaTeX source with single backslashes is either invalid
 * JSON (`\sqrt`: there is no `\s` escape) or, worse, valid JSON that means
 * something else (`\frac` is a form feed followed by "rac"). The reader here is
 * therefore lenient: a backslash that can only have been meant for LaTeX is read
 * as LaTeX, and reported, so the tool can say which commands need a second
 * backslash and offer the corrected text.
 *
 * Which backslashes count as lost follows quiz-authoring-advice.js
 * (lostBackslash), the check the validator runs: `\b` and `\f` anywhere; `\t`,
 * `\r`, and `\n` directly followed by a letter only inside a formula, because
 * prose and code may contain tabs and line breaks on purpose. A backslash
 * before a character that JSON does not escape at all is lost wherever it is.
 *
 * No dependencies: quiz-tools.js is bundled for the browser.
 */

/** Code is not math: a `$` in a bash sample is a variable. */
const CODE = /```[\s\S]*?(?:```|$)|<(pre|code)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/**
 * The delimiters math-renderer.js knows, longest first. `\\(` is how a quiz
 * file writes `\(`; a single-backslash `\(` is there for text that lost it.
 */
const DELIMITERS = [
  ['$$', '$$'],
  ['\\\\[', '\\\\]'],
  ['\\\\(', '\\\\)'],
  ['\\[', '\\]'],
  ['\\(', '\\)'],
  ['$', '$'],
];

/**
 * The spans of `text` inside formula delimiters, as [start, end) of their
 * content. Works on the JSON form as well as on the plain text, because
 * neither `$` nor a backtick is ever escaped, and both spellings of `\(` and
 * `\[` are listed.
 */
function formulaRegions(text) {
  const blanked = text.replace(CODE, (code) => ' '.repeat(code.length));
  const regions = [];
  let i = 0;
  scan: while (i < blanked.length) {
    for (const [left, right] of DELIMITERS) {
      if (!blanked.startsWith(left, i)) continue;
      const end = blanked.indexOf(right, i + left.length);
      if (end === -1) continue;
      regions.push([i + left.length, end]);
      i = end + right.length;
      continue scan;
    }
    i++;
  }
  return regions;
}

/**
 * Text as the content of a JSON string -- what goes between the quotes of
 * `"text": "…"`. Every backslash is doubled; quotes and line breaks are escaped.
 *
 * @param {string} text
 * @returns {string}
 */
function encodeText(text) {
  return JSON.stringify(text.replace(/\r\n?/g, '\n')).slice(1, -1);
}

/**
 * The reverse of encodeText, lenient about single backslashes in LaTeX.
 *
 * @param {string} encoded the content of a JSON string, with or without quotes
 * @returns {{text: string, lost: string[]}} `lost` lists the LaTeX commands
 *   that were written with one backslash, such as `\frac`, in order.
 * @throws {SyntaxError} when the text is not a JSON string even so: an
 *   unescaped quote or a real line break
 */
function decodeText(encoded) {
  let raw = encoded.trim();
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);

  const regions = formulaRegions(raw);
  const inFormula = (index) => regions.some(([start, end]) => index >= start && index < end);

  let repaired = '';
  const lost = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '\\') {
      repaired += raw[i];
      continue;
    }
    const next = raw[i + 1] ?? '';
    const valid =
      next === '\\' || next === '"' || next === '/' ||
      (next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) ||
      (next === 'n' && !(inFormula(i) && /[A-Za-z]/.test(raw[i + 2] ?? ''))) ||
      ((next === 't' || next === 'r') && !inFormula(i));
    if (valid) {
      repaired += raw[i] + next;
      i++;
    } else {
      // A LaTeX backslash: keep it as one, written as JSON wants it.
      repaired += '\\\\';
      if (next !== '') lost.push('\\' + /^[^\s]?[A-Za-z]*/.exec(raw.slice(i + 1))[0]);
    }
  }

  return { text: JSON.parse(`"${repaired}"`), lost };
}

/**
 * Advice on the plain text: a formula without its closing `$`, and formulas
 * whose backslashes are already doubled (text from a quiz file pasted into the
 * wrong box).
 *
 * @param {string} text
 * @returns {{unclosed: boolean, doubled: string|null}} `doubled` is the first
 *   doubled command found, such as `\\frac`
 */
function adviseOnText(text) {
  const outsideCode = text.replace(CODE, '');
  const singles = outsideCode.replace(/\$\$[\s\S]*?\$\$/g, '').split('$').length - 1;
  let doubled = null;
  for (const [start, end] of formulaRegions(text)) {
    // `\\` alone is a LaTeX line break; `\\frac` is a doubled command.
    const match = /\\\\[A-Za-z]{2,}/.exec(text.slice(start, end));
    if (match) {
      doubled = match[0];
      break;
    }
  }
  return { unclosed: singles % 2 === 1, doubled };
}

export { encodeText, decodeText, adviseOnText, formulaRegions };
