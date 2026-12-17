/**
 * The documentation page for quiz authors: the table of contents on narrow
 * screens, and the examples. The demo page (demo.html) shares the design and
 * uses this script for its table of contents and its copyable text.
 *
 * ## Examples
 *
 * Every example is a `<script type="application/json" class="snippet">` block
 * in the page, i.e. plain JSON exactly as an author would copy it -- not HTML
 * with every `<` escaped, which is how examples quietly stop matching the
 * format. test/documentation.test.js parses each one and runs it through the
 * validator and the render pipeline, so an example that would not work fails a
 * test rather than a lecturer.
 *
 * This script turns each block into a coloured, read-only listing with a Copy
 * button, and a Download button for complete quizzes (`data-file`). The
 * colouring is a small tokenizer rather than highlight.js: JSON needs no more,
 * and the page's CSP (`script-src 'self'`) wants one small, local script.
 *
 * Example texts contain HTML that must be *shown*, so nothing here reaches
 * innerHTML; every span is built with textContent.
 *
 * `pre.copyable` blocks (the sample request to the AI, the embedding snippet)
 * get a Copy button too.
 */

const $ = (id) => document.getElementById(id);

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/* ------------------------------------------------------ table of contents */

/**
 * On narrow screens the table of contents is an overlay behind a button. On
 * wide screens the CSS shows it as a sticky column and none of this matters:
 * the button and the backdrop are not displayed.
 */
function setUpTableOfContents() {
  const button = $('toc-button');
  const toc = $('toc');
  const backdrop = $('toc-backdrop');

  const setOpen = (open) => {
    toc.classList.toggle('toc--open', open);
    button.setAttribute('aria-expanded', String(open));
    backdrop.hidden = !open;
    if (open) toc.querySelector('a')?.focus();
  };

  button.addEventListener('click', () => setOpen(!toc.classList.contains('toc--open')));
  backdrop.addEventListener('click', () => setOpen(false));
  toc.addEventListener('click', (event) => {
    if (event.target.closest('a') && toc.classList.contains('toc--open')) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && toc.classList.contains('toc--open')) {
      setOpen(false);
      button.focus();
    }
  });
}

/* --------------------------------------------------------------- examples */

/** Remove the indentation the HTML source gave the block, and blank edges. */
function dedent(text) {
  const lines = text.replace(/^\s*\n/, '').replace(/\s+$/, '').split('\n');
  const indent = Math.min(
    ...lines.filter((line) => line.trim() !== '').map((line) => line.match(/^ */)[0].length),
  );
  return lines.map((line) => line.slice(indent)).join('\n');
}

/** Strings, numbers, literals and punctuation; everything else is whitespace. */
const JSON_TOKEN = /"(?:[^"\\\n]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|[{}[\],:]/g;

/** `text` as a list of nodes: coloured spans and the plain text between them. */
function colourJson(text) {
  const nodes = [];
  let last = 0;
  for (const match of text.matchAll(JSON_TOKEN)) {
    if (match.index > last) nodes.push(document.createTextNode(text.slice(last, match.index)));
    const token = match[0];
    let kind;
    if (token.startsWith('"')) {
      // A string followed by a colon is a property name.
      kind = /^\s*:/.test(text.slice(match.index + token.length)) ? 'key' : 'string';
    } else if (/^[{}[\],:]$/.test(token)) {
      kind = 'punctuation';
    } else if (/^(?:true|false|null)$/.test(token)) {
      kind = 'literal';
    } else {
      kind = 'number';
    }
    nodes.push(el('span', `json-${kind}`, token));
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(document.createTextNode(text.slice(last)));
  return nodes;
}

/** Copies `text`; if the browser refuses, selects `pre` so the reader can. */
async function copy(text, pre, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(pre);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    button.textContent = 'Press Ctrl+C / ⌘C';
  }
  setTimeout(() => {
    button.textContent = label;
  }, 2000);
}

/** A generated file reaches the disk the only way a static page can: a click. */
function download(fileName, text) {
  const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoking immediately is safe: the click has already started the download.
  URL.revokeObjectURL(url);
}

function smallButton(label) {
  return el('button', 'btn btn--secondary btn--small', label);
}

function renderSnippet(block) {
  const text = dedent(block.textContent);

  const figure = el('figure', 'snippet');
  const bar = el('figcaption', 'snippet__bar');
  bar.appendChild(el('span', '', block.dataset.label || 'Example'));
  const actions = el('span', 'snippet__actions');
  bar.appendChild(actions);

  const pre = el('pre');
  const code = el('code');
  code.append(...colourJson(text));
  pre.appendChild(code);

  const copyButton = smallButton('Copy');
  copyButton.type = 'button';
  copyButton.addEventListener('click', () => copy(text, pre, copyButton));
  actions.appendChild(copyButton);

  if (block.dataset.file) {
    const downloadButton = smallButton('Download');
    downloadButton.type = 'button';
    downloadButton.addEventListener('click', () => download(block.dataset.file, text));
    actions.appendChild(downloadButton);
  }

  figure.append(bar, pre);
  block.replaceWith(figure);
}

function renderCopyable(pre) {
  const box = el('div', 'copy-box');
  pre.replaceWith(box);
  box.appendChild(pre);
  const button = smallButton('Copy');
  button.type = 'button';
  button.addEventListener('click', () => copy(pre.textContent, pre, button));
  box.appendChild(button);
}

setUpTableOfContents();
document.querySelectorAll('script.snippet[type="application/json"]').forEach(renderSnippet);
document.querySelectorAll('pre.copyable').forEach(renderCopyable);
