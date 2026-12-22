/**
 * The code-fence syntax of quiz texts, shared by the server's renderer
 * (code-renderer.js) and the "Prepare source code" tool on the documentation
 * page (web/js/quiz-tools.js).
 *
 * The tool turns source code into the string a quiz file needs and back. It
 * must read and write fences exactly as the renderer reads them, so the
 * pattern and the language labels live here, once, rather than in two copies
 * that drift. This module has no dependencies: quiz-tools.js is bundled for
 * the browser, and highlight.js, which the renderer needs, has no business
 * there.
 */

/**
 * Spellings a lecturer is likely to type, mapped to the grammar that handles
 * them. Everything here is an *author-facing* convenience; the canonical names
 * are the keys of LANGUAGES in code-renderer.js.
 */
const ALIASES = new Map(Object.entries({
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  'c++': 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  h: 'c',
  hpp: 'cpp',
  js: 'javascript',
  mjs: 'javascript',
  node: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  jsx: 'javascript',
  py: 'python',
  python3: 'python',
  golang: 'go',
  rs: 'rust',
  md: 'markdown',
  yml: 'yaml',
  html: 'xml',
  xhtml: 'xml',
  svg: 'xml',
  jsonc: 'json'
}));

/** Language labels that explicitly mean "do not highlight this". */
const PLAIN_LANGUAGES = new Set(['text', 'plain', 'plaintext', 'txt', 'none', 'nohighlight']);

/**
 * A fenced block: an opening fence at the start of a line, an optional info
 * string, the body, and a closing fence of at least the same length. An
 * unterminated fence runs to the end of the text -- the same forgiving reading
 * Markdown gives it, and the one that loses the least of the author's content.
 *
 * Global and stateful: callers reset `lastIndex` or copy it.
 */
const FENCE_PATTERN = /^([ \t]*)(`{3,})[ \t]*([^\n`]*)\n([\s\S]*?)(?:^[ \t]*\2`*[ \t]*$|(?![\s\S]))/gm;

/** The language word of an info string: "js {highlight=2}" -> "js". */
function languageLabel(info) {
  return info.trim().split(/[\s,{]/, 1)[0].toLowerCase();
}

/**
 * Source code as the content of a JSON string -- what goes between the quotes
 * of `"text": "…"`. The result starts with `\n`, so it can follow the question
 * text directly: the opening fence must start a line.
 *
 * The fence is one backtick longer than the longest run of backticks that
 * starts a line of the code, so a Markdown example that contains a fence of its
 * own is not cut short.
 *
 * @param {string} code as the author typed or pasted it
 * @param {string} language the label after the opening fence; '' for none
 * @returns {string}
 */
function encodeCodeBlock(code, language) {
  const body = code
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
  const longest = Math.max(0, ...[...body.matchAll(/^[ \t]*(`+)/gm)].map(([, run]) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const block = `\n${fence}${language}\n${body}\n${fence}`;
  // JSON.stringify writes \n, \t, \", \\ and control characters; drop its quotes.
  return JSON.stringify(block).slice(1, -1);
}

/**
 * The reverse of encodeCodeBlock: the first code block of a JSON string, with
 * or without its surrounding quotes. A text without a fence is returned whole,
 * as code without a language.
 *
 * @param {string} encoded
 * @returns {{code: string, language: string|null, blocks: number}} `language`
 *   is the label as written ('' for none, null when there was no fence);
 *   `blocks` counts the code blocks in the text.
 * @throws {SyntaxError} when the text is not the content of a JSON string
 */
function decodeCodeBlock(encoded) {
  let inner = encoded.trim();
  if (inner.length >= 2 && inner.startsWith('"') && inner.endsWith('"')) inner = inner.slice(1, -1);
  const text = JSON.parse(`"${inner}"`);

  const matches = [...text.matchAll(new RegExp(FENCE_PATTERN.source, FENCE_PATTERN.flags))];
  if (matches.length === 0) return { code: text, language: null, blocks: 0 };

  const [, , , info, body] = matches[0];
  return {
    code: body.replace(/^\n+/, '').replace(/\s+$/, ''),
    language: languageLabel(info),
    blocks: matches.length,
  };
}

export { ALIASES, PLAIN_LANGUAGES, FENCE_PATTERN, languageLabel, encodeCodeBlock, decodeCodeBlock };
