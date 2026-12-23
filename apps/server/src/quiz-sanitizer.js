/**
 * Safety net for lecturer-authored quiz markup.
 *
 * Question text and options are deliberately rendered as HTML (they may contain
 * inline SVG, tables, code, and KaTeX output), so they cannot be escaped. The
 * threat model here is NOT a malicious quiz author: whoever writes the quiz
 * already controls the presentation, and by holding the quiz JSON they already
 * hold the presenter token. The purpose of this module is to stop an author
 * from accidentally breaking their own quiz -- pasting markup that carries a
 * stray event handler, a <script> block copied along with a snippet from the
 * web, or a <style> rule that leaks out and wrecks the surrounding page.
 *
 * Every '<' it lets through starts a tag it has cleaned; anything else is
 * escaped or removed, so the browser reads the markup as this module does.
 * test/browser/sanitizer-parse.test.js checks that with a real HTML parser.
 *
 * Still, this is a *blocklist*, and a blocklist on HTML is not a security
 * boundary. It must never be relied upon to make untrusted input safe.
 * Untrusted input (anything originating from a participant) is escaped or
 * inserted via textContent instead, and never passes through here.
 *
 * "The author is trusted" describes what the markup may do in a browser. It
 * says nothing about the server: anyone can open a room with a quiz of their
 * own, so this module -- like the renderers it runs between -- runs in the
 * render worker, not in the API server process (see render-sandbox.js).
 */

/** Elements dropped together with their content. */
const FORBIDDEN_ELEMENTS = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'link',
  'meta',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'template',
  // Their content is plain text to a browser, but markup to this module.
  'noscript',
  'noembed',
  'noframes',
  'xmp',
  'plaintext'
]);

/** Attributes whose value is treated as a URL. */
const URL_ATTRIBUTES = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'data']);

/** URL schemes that execute code rather than fetch a resource. */
const DANGEROUS_SCHEME = /^(?:javascript|vbscript|livescript|data:text\/html)/i;

/**
 * Comments, `<!DOCTYPE …>`, `<?xml …?>` and CDATA sections, ended where a
 * browser ends them. Each can hide what looks like a tag here:
 * `<!--<img title="-->` ends the comment in a browser. A browser shows none
 * of them, except the text of a CDATA section (group 2) inside `<svg>` or
 * `<math>`, which may be a diagram's label.
 *
 * A complete tag (group 1) is matched first and left alone: what looks like
 * a comment inside one, as in `<span title="<!--">`, is an attribute value
 * to a browser, not the start of a comment.
 */
const DECLARATION_PATTERN = /(<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:"[^"]*"|'[^']*'|[^>"'])*>)|<!--(?:>|->|[\s\S]*?(?:--!?>|$))|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<[!?][^>]*(?:>|$)/g;

/**
 * Remove comments and declarations, and turn each CDATA section into the
 * text it stands for, escaped: what was text stays text, wherever it is.
 */
function replaceDeclarations(html) {
  return html.replace(DECLARATION_PATTERN, (_, tag, cdataText) => {
    if (tag !== undefined) return tag;
    if (cdataText === undefined) return '';
    return cdataText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  });
}

/**
 * Matches a start or end tag, tolerating quoted attribute values containing
 * '>'; failing that, any other '<' a browser would read as the start of
 * markup. Such a '<' begins a tag this module cannot read, for example one
 * with a quote that is never closed (`<img src=x" onerror=…>`), and is
 * escaped. So every '<' that reaches the browser starts a tag cleaned here.
 */
const TAG_PATTERN = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)\/?>|<(?=[a-zA-Z/!?])/g;

/** Matches a single attribute: name, optional ="value" / ='value' / =value. */
const ATTRIBUTE_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

/**
 * Normalize an attribute value far enough to recognize a disguised scheme:
 * strip quotes, decode HTML entities, and remove whitespace/control characters
 * that browsers ignore when parsing a URL (e.g. "java\tscript:").
 */
function normalizeUrlValue(rawValue) {
  if (rawValue === undefined) return '';
  let value = rawValue;
  // ATTRIBUTE_PATTERN only matches a quoted value together with its closing quote.
  if (value.startsWith('"') || value.startsWith("'")) {
    value = value.slice(1, -1);
  }
  value = value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '')
    .replace(/&newline;/gi, '');
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0020\u00a0\u007f]/g, '').toLowerCase();
}

/**
 * Remove forbidden elements together with the content they wrap.
 * Unbalanced or self-closing occurrences are removed as bare tags.
 */
function stripForbiddenElements(html, warnings) {
  let result = html;
  for (const tag of FORBIDDEN_ELEMENTS) {
    const withContent = new RegExp(`<${tag}\\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
    const bare = new RegExp(`<\\/?${tag}\\b(?:"[^"]*"|'[^']*'|[^>"'])*\\/?>`, 'gi');
    result = result.replace(withContent, () => {
      warnings.push(`removed <${tag}> element`);
      return '';
    });
    result = result.replace(bare, () => {
      warnings.push(`removed <${tag}> element`);
      return '';
    });
  }
  return result;
}

/** Rewrite the attribute list of a single tag, dropping unsafe attributes. */
// Practice authors are trusted. Keep the student on the quiz page and avoid
// requests to other sites. Math styles are generated after this pass.
const PRACTICE_TAGS = new Set((
  'a abbr b bdi bdo blockquote br caption cite code col colgroup dd del div dl dt em figcaption figure ' +
  'h1 h2 h3 h4 h5 h6 hr i ins kbd li mark ol p pre q rp rt ruby s samp small span strong sub sup ' +
  'table tbody td tfoot th thead tr u ul var wbr svg g path rect circle ellipse line polyline polygon ' +
  'text tspan title desc defs marker clippath lineargradient radialgradient stop'
).split(' '));
const PRACTICE_ATTRIBUTES = new Set((
  'id class lang dir title role aria-label aria-hidden colspan rowspan scope start reversed type ' +
  'xmlns viewbox width height preserveaspectratio x y x1 y1 x2 y2 cx cy r rx ry dx dy points d ' +
  'transform opacity stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-opacity ' +
  'fill-opacity fill-rule font-size font-weight font-family text-anchor dominant-baseline offset ' +
  'markerwidth markerheight refx refy orient stop-opacity'
).split(' '));

function practiceAttribute(name, raw) {
  if (PRACTICE_ATTRIBUTES.has(name)) return true;
  const value = (raw ?? '').replace(/^["']|["']$/g, '').trim();
  if (name === 'style') return /^text-align\s*:\s*(left|right|center|start|end|justify)\s*;?$/i.test(value);
  if (['fill', 'stroke', 'stop-color'].includes(name)) {
    return /^(?:[a-z]+|#[a-f0-9]{3,8}|rgba?\([\d.,% ]+\))$/i.test(value);
  }
  return false;
}

function cleanAttributes(tagName, attributeText, warnings, practice) {
  let cleaned = '';
  let match;
  ATTRIBUTE_PATTERN.lastIndex = 0;
  while ((match = ATTRIBUTE_PATTERN.exec(attributeText)) !== null) {
    const [, name, rawValue] = match;
    const lowerName = name.toLowerCase();

    if (practice && !practiceAttribute(lowerName, rawValue)) {
      warnings.push(`removed ${lowerName} from <${tagName}> in practice mode`);
      continue;
    }
    if (lowerName.startsWith('on')) {
      warnings.push(`removed inline event handler ${lowerName}="..." from <${tagName}>`);
      continue;
    }

    if (URL_ATTRIBUTES.has(lowerName) && DANGEROUS_SCHEME.test(normalizeUrlValue(rawValue))) {
      warnings.push(`removed ${lowerName} with an executable URL scheme from <${tagName}>`);
      continue;
    }

    cleaned += rawValue === undefined ? ` ${name}` : ` ${name}=${rawValue}`;
  }
  return cleaned;
}

/**
 * Sanitize a single HTML fragment authored by the lecturer.
 *
 * @param {string} html
 * @returns {{html: string, warnings: string[]}}
 */
function sanitizeHtml(html, practice = false) {
  const warnings = [];
  if (typeof html !== 'string' || html === '') {
    return { html: typeof html === 'string' ? html : '', warnings };
  }

  const withoutDeclarations = replaceDeclarations(html);
  const withoutForbidden = stripForbiddenElements(withoutDeclarations, warnings);

  TAG_PATTERN.lastIndex = 0;
  const result = withoutForbidden.replace(TAG_PATTERN, (tag, tagName, attributeText, offset) => {
    if (tagName === undefined) {
      const excerpt = withoutForbidden.slice(offset, offset + 20).split('\n')[0];
      warnings.push(`"${excerpt}" is not a complete tag and is shown as text; write &lt; for a "<" that starts no tag`);
      return '&lt;';
    }
    if (practice && !PRACTICE_TAGS.has(tagName.toLowerCase())) {
      warnings.push(`removed <${tagName}> in practice mode`);
      return '';
    }
    // A browser ignores the attributes of an end tag; dropping them keeps it that way.
    if (tag.startsWith('</')) return `</${tagName}>`;
    const selfClosing = /\/>$/.test(tag);
    const cleanedAttributes = cleanAttributes(tagName, attributeText, warnings, practice);
    return `<${tagName}${cleanedAttributes}${selfClosing ? ' /' : ''}>`;
  });

  return { html: result, warnings };
}

/**
 * Sanitize every author-controlled HTML field of a quiz.
 * Returns a new quiz object plus a human-readable list of what was changed, so
 * the presenter can be told about markup that was silently dropped.
 *
 * @param {object} quiz
 * @returns {{quiz: object, warnings: string[]}}
 */
function sanitizeQuiz(quiz, practice = false) {
  const warnings = [];

  const questions = quiz.questions.map((question, index) => {
    const sanitized = { ...question };
    const label = `question ${index + 1}`;

    const text = sanitizeHtml(question.text, practice);
    sanitized.text = text.html;
    warnings.push(...text.warnings.map(w => `${label}: ${w}`));

    if (Array.isArray(question.options)) {
      sanitized.options = question.options.map((option, optionIndex) => {
        const cleaned = sanitizeHtml(option, practice);
        warnings.push(...cleaned.warnings.map(w => `${label}, option ${optionIndex + 1}: ${w}`));
        return cleaned.html;
      });
    }

    return sanitized;
  });

  return { quiz: { ...quiz, questions }, warnings };
}

export { sanitizeHtml, sanitizeQuiz, FORBIDDEN_ELEMENTS };
