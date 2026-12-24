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
 * '>'; failing that, any other '<'. If a browser would read that one as the
 * start of markup, it begins a tag this module cannot read, for example one
 * with a quote that is never closed (`<img src=x" onerror=…>`), and is
 * escaped. So every '<' that reaches the browser starts a tag cleaned here.
 */
const TAG_PATTERN = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)\/?>|</g;
/** What makes a browser take the '<' before it for the start of markup. */
const MARKUP_START = /[a-zA-Z/!?]/;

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

/* ------------------------------------------------------- practice quizzes */

// Practice authors are trusted. Keep the student on the quiz page and avoid
// requests to other sites. Math styles are generated after this pass.
// Unlike the rest of this module, these are lists of what is allowed.
const setOf = (...names) => new Set(names.join(' ').split(' '));

const PRACTICE_TAGS = setOf(
  'a abbr b bdi bdo blockquote br caption cite code col colgroup dd del div dl dt em figcaption figure',
  'h1 h2 h3 h4 h5 h6 hr i ins kbd li mark ol p pre q rp rt ruby s samp small span strong sub sup',
  'table tbody td tfoot th thead tr u ul var wbr svg g path rect circle ellipse line polyline polygon',
  'text tspan title desc defs marker clippath mask pattern lineargradient radialgradient stop'
);

/** Allowed with any value. */
const PRACTICE_ATTRIBUTES = setOf(
  'id class lang dir title role aria-label aria-hidden colspan rowspan scope start reversed type',
  'xmlns viewbox width height preserveaspectratio x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy points d',
  'transform font-size font-family text-anchor dominant-baseline offset',
  'markerwidth markerheight markerunits refx refy orient gradientunits gradienttransform spreadmethod',
  'patternunits patterncontentunits patterntransform clippathunits maskunits maskcontentunits'
);

/* What a drawing, or text, looks like. SVG accepts most of it as attributes and
   in `style` alike, and drawing programs write either, so both get one check. */
const COLOR_PROPERTIES = setOf('color stop-color background-color');
const PAINT_PROPERTIES = setOf('fill stroke');
const REFERENCE_PROPERTIES = setOf('marker-start marker-mid marker-end clip-path mask');
const PLAIN_PROPERTIES = setOf(
  'opacity fill-opacity stroke-opacity stop-opacity fill-rule clip-rule stroke-width stroke-linecap',
  'stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset font-style font-weight text-decoration'
);

/** `red`, `currentColor`, `none`, `#c00`, `rgb(200 0 0 / 50%)`, `hsl(120deg, 50%, 40%)`, ... */
const COLOR = /^(?:[a-z]+|#[\da-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([\w\s.,%/+-]+\))$/i;
/** `url(#id)`: something defined in the page itself. Any other url() is a request. */
const LOCAL_REFERENCE = /^url\(\s*(["']?)#[\w.:-]+\1\s*\)$/i;
/** Numbers and words; nothing that could be a function, an escape or a comment. */
const PLAIN_VALUE = /^[\w\s.,%#+-]+$/;

function isPracticeProperty(name, value) {
  if (COLOR_PROPERTIES.has(name)) return COLOR.test(value);
  if (PAINT_PROPERTIES.has(name)) return COLOR.test(value) || LOCAL_REFERENCE.test(value);
  if (REFERENCE_PROPERTIES.has(name)) return value === 'none' || LOCAL_REFERENCE.test(value);
  return PLAIN_PROPERTIES.has(name) && PLAIN_VALUE.test(value);
}

function isPracticeDeclaration(name, value) {
  if (name === 'text-align') return /^(?:left|right|center|start|end|justify)$/i.test(value);
  // The short form of background-color. As an attribute it would name a picture.
  if (name === 'background') return COLOR.test(value);
  return isPracticeProperty(name, value);
}

/** Splits the declarations of a `style` value into those to keep, and the names of the others. */
function practiceStyle(style) {
  const kept = [];
  const dropped = [];
  for (const declaration of style.split(';').map((part) => part.trim()).filter(Boolean)) {
    const [name, ...rest] = declaration.split(':');
    const property = name.trim().toLowerCase();
    if (isPracticeDeclaration(property, rest.join(':').trim())) kept.push(declaration);
    else dropped.push(property);
  }
  return { kept, dropped };
}

/**
 * What to write for the value of an attribute in a practice quiz, or null to
 * leave the attribute out.
 */
function practiceValue(tagName, name, rawValue, warnings) {
  const value = (rawValue ?? '').replace(/^["']|["']$/g, '').trim();
  if (name !== 'style') {
    if (PRACTICE_ATTRIBUTES.has(name) || isPracticeProperty(name, value)) return rawValue;
    warnings.push(`removed ${name} from <${tagName}> in practice mode`);
    return null;
  }
  const { kept, dropped } = practiceStyle(value);
  if (dropped.length === 0) return rawValue;
  warnings.push(`removed ${dropped.join(', ')} from the style of <${tagName}> in practice mode`);
  // The author's own quotes: the value cannot contain them.
  const quote = rawValue.startsWith("'") ? "'" : '"';
  return kept.length === 0 ? null : `${quote}${kept.join('; ')}${quote}`;
}

/* ------------------------------------------------------------- every quiz */

/** Rewrite the attribute list of a single tag, dropping unsafe attributes. */
function cleanAttributes(tagName, attributeText, warnings, practice) {
  let cleaned = '';
  let match;
  ATTRIBUTE_PATTERN.lastIndex = 0;
  while ((match = ATTRIBUTE_PATTERN.exec(attributeText)) !== null) {
    const [, name, writtenValue] = match;
    const lowerName = name.toLowerCase();

    const rawValue = practice ? practiceValue(tagName, lowerName, writtenValue, warnings) : writtenValue;
    if (rawValue === null) continue;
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
      if (!MARKUP_START.test(withoutForbidden.charAt(offset + 1))) {
        // Text to a browser, as it stands. But in a practice quiz the tag after
        // it may be dropped below, and what follows that would become its tag:
        // `<<x>img src=…>`.
        return practice ? '&lt;' : '<';
      }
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
