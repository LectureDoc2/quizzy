/**
 * The authoring tools: validate a quiz, encrypt a quiz, generate a secret,
 * prepare source code and formulas for a question (and read them back out of one).
 * They are part of the documentation page for quiz authors,
 * web/documentation.html (tools.html only redirects there).
 *
 * ## Why this is a page and not an endpoint
 *
 * Every operation here runs in the browser and nothing is uploaded. That is not
 * a convenience, it is the point. Validation only needs the file, and encryption
 * needs the file *and the password* -- and a password that protects a blob
 * published inside a deck is precisely the thing that should never be posted to
 * a server, appear in an access log, or sit in a reverse proxy's request buffer.
 * A `POST /api/encrypt` would have been a new route accepting an arbitrary body
 * and holding lecturers' passwords in memory; there is nothing it could do that
 * `crypto.subtle` in the author's own tab cannot.
 *
 * So the API server gains no route, Caddy gains no rule, and this page is a
 * static file like every other page in `dist/app/`.
 *
 * ## Why it imports the server's modules
 *
 * `validateQuiz` is the function the server runs before it will create a room,
 * and `checkAuthoring` and `checkSecret` are the ones `tools/validate-quiz.js`
 * runs on the command line. All are imported here rather than reimplemented,
 * so "valid on the tools page" cannot come to mean something different from
 * "valid at `create_room`". esbuild inlines them, and `@lecturedoc2/libcrypto` with them,
 * into `/js/quiz-tools.js`.
 *
 * ## Secure context
 *
 * `crypto.subtle` is undefined outside HTTPS and localhost, so encryption and
 * secret generation are unavailable there and say so up front. Validation is
 * pure JavaScript and keeps working.
 */
import { validateQuiz, locateQuizMessages } from '../../src/quiz-validator.js';
import { checkSecret, generateSecret } from '../../src/quiz-secret-advice.js';
import { checkAuthoring } from '../../src/quiz-authoring-advice.js';
import { encryptQuiz, PBKDF2_ITERATIONS } from '../../src/quiz-encryption.js';
import { parseJson, formatJsonError } from '../../src/json-location.js';
import { ALIASES, PLAIN_LANGUAGES, encodeCodeBlock, decodeCodeBlock } from '../../src/code-fence.js';
import { encodeText, decodeText, adviseOnText } from '../../src/formula-escape.js';

const $ = (id) => document.getElementById(id);

/** Every message on this page is built from text nodes; see renderMessage. */
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * Quiz files are untrusted input -- a title is lecturer-authored markup and the
 * validator quotes offending values back verbatim -- so nothing on this page
 * ever reaches innerHTML. The messages also carry the command line tool's
 * newlines and indentation, which `white-space: pre` in documentation.css keeps.
 */
function renderMessage(parent, kind, text) {
  parent.appendChild(el('p', `message message--${kind}`, text));
}

/* ------------------------------------------------------------------ helpers */

const readAsText = (file) => file.text();

/** `analysis-quiz.de.json` -> `analysis-quiz.de.encrypted.txt`, as in quizzes/. */
function encryptedName(fileName) {
  return fileName.replace(/\.json$/i, '') + '.encrypted.txt';
}

/**
 * The whole verdict on one file: the structural check the server makes, plus
 * the advice it deliberately does not give -- how the quiz is written, and its
 * `secret`.
 */
function inspect(text) {
  let quiz;
  try {
    quiz = parseJson(text);
  } catch (err) {
    // Several lines (position, offending line, caret); .message keeps them.
    return { errors: [formatJsonError(err)], warnings: [] };
  }

  const structure = validateQuiz(quiz);
  if (!structure.valid) return { quiz, errors: locateQuizMessages(text, structure.errors), warnings: [] };

  const count = quiz.questions.length;
  return {
    quiz,
    errors: [],
    warnings: [
      ...locateQuizMessages(text, structure.warnings),
      ...checkAuthoring(quiz, text),
      ...checkSecret(quiz),
    ],
    summary: `${count} question${count === 1 ? '' : 's'}` + (quiz.title ? ` — ${quiz.title}` : ''),
  };
}

/** A generated file reaches the disk the only way a static page can: a click. */
function download(fileName, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoking immediately is safe: the click has already started the download.
  URL.revokeObjectURL(url);
}

/* ----------------------------------------------------------------- validate */

async function runValidation() {
  const output = $('validate-output');
  output.replaceChildren();

  const files = [...$('validate-files').files];
  if (files.length === 0) {
    renderMessage(output, 'error', 'Choose at least one quiz file first.');
    return;
  }

  for (const file of files) {
    const result = el('div', 'result');
    const { errors, warnings, summary } = inspect(await readAsText(file));

    // The three verdicts, and the three markers, of tools/validate-quiz.js.
    if (errors.length > 0) {
      result.appendChild(el('h3', 'result__name result__name--error', `✗ ${file.name}`));
      for (const error of errors) renderMessage(result, 'error', error);
    } else if (warnings.length > 0) {
      result.appendChild(el('h3', 'result__name result__name--warning', `! ${file.name}  (${summary})`));
      for (const warning of warnings) renderMessage(result, 'warning', warning);
    } else {
      result.appendChild(el('h3', 'result__name result__name--ok', `✓ ${file.name}  (${summary})`));
    }

    output.appendChild(result);
  }
}

/* ------------------------------------------------------------------ encrypt */

async function runEncryption() {
  const output = $('encrypt-output');
  const button = $('encrypt-run');
  output.replaceChildren();

  const file = $('encrypt-file').files[0];
  const password = $('encrypt-password').value;
  const repeated = $('encrypt-password-repeat').value;

  if (!file) {
    renderMessage(output, 'error', 'Choose a quiz file first.');
    return;
  }
  if (password === '') {
    renderMessage(output, 'error', 'A password is required.');
    return;
  }
  /* Asked twice on purpose. A mistyped password here is not noticed until a
     lecture hall full of people cannot open the quiz, and by then the blob is
     already published in the deck. */
  if (password !== repeated) {
    renderMessage(output, 'error', 'The two passwords do not match.');
    return;
  }

  const text = await readAsText(file);
  const { errors, warnings, summary } = inspect(text);

  /* Errors block: an unusable quiz encrypted into an opaque blob is a problem
     that surfaces at the worst possible moment. Warnings do not, matching the
     command line tool's default -- a quiz without a secret is still a quiz. */
  if (errors.length > 0) {
    renderMessage(output, 'error', `${file.name} cannot be used and was not encrypted:`);
    for (const error of errors) renderMessage(output, 'error', error);
    return;
  }
  for (const warning of warnings) renderMessage(output, 'warning', warning);

  button.disabled = true;
  const progress = el(
    'p',
    'message message--info',
    `Deriving the key (${PBKDF2_ITERATIONS.toLocaleString('en')} PBKDF2 iterations). This takes a moment.`,
  );
  output.appendChild(progress);

  try {
    const encrypted = await encryptQuiz(text, password);
    const outputName = encryptedName(file.name);
    download(outputName, encrypted);
    progress.remove();
    renderMessage(output, 'ok', `✓ ${outputName} downloaded  (${summary})`);
    /* The component reads the encrypted text from its `quiz` attribute; it has
       no attribute that loads it from a file. */
    renderMessage(
      output,
      'info',
      'To embed it in your slides, put the content of\n' +
        `    ${outputName}\n` +
        'into the quiz attribute:\n' +
        '    <ld-quiz encrypted quiz="…"></ld-quiz>',
    );
  } catch (err) {
    progress.remove();
    renderMessage(output, 'error', `Encryption failed: ${err.message}`);
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------- secret */

function runSecretGeneration() {
  const value = generateSecret();
  $('secret-value').textContent = value;
  $('secret-copy').disabled = false;
  $('secret-output').replaceChildren();
}

async function copySecret() {
  const output = $('secret-output');
  output.replaceChildren();
  try {
    await navigator.clipboard.writeText($('secret-value').textContent);
    renderMessage(output, 'ok', 'Copied.');
  } catch {
    // Clipboard access can be refused; the value is on screen either way.
    renderMessage(output, 'warning', 'The browser refused clipboard access — select the value and copy it.');
  }
}

/* -------------------------------------------------------------------- code */

/*
 * Two boxes kept in step: the code as written, and the same code as the
 * content of a JSON string. Typing in either rewrites the other, so a lecturer
 * can also read a code block back out of an existing quiz. Setting `.value`
 * fires no input event, so the two handlers cannot chase each other.
 *
 * The fence syntax comes from code-fence.js, which the server's renderer uses
 * too: what this tool writes is what the server reads.
 */

function encodeSource() {
  const code = $('code-source').value;
  $('code-output').replaceChildren();
  $('code-encoded').value = code.trim() === '' ? '' : encodeCodeBlock(code, $('code-language').value);
  $('code-copy').disabled = $('code-encoded').value === '';
}

/** Selects the language of a decoded block; returns a warning, or null. */
function selectLanguage(label) {
  const select = $('code-language');
  const offered = new Set([...select.options].map((option) => option.value));
  let value = label;
  if (label === '' || PLAIN_LANGUAGES.has(label)) value = 'text';
  else if (!offered.has(label) && offered.has(ALIASES.get(label))) value = ALIASES.get(label);

  if (offered.has(value)) {
    select.value = value;
    return null;
  }
  select.value = 'text';
  return `Quizzy does not colour the language "${label}"; it shows the code as plain text.`;
}

function decodeEncoded() {
  const output = $('code-output');
  const encoded = $('code-encoded').value;
  output.replaceChildren();
  $('code-copy').disabled = encoded.trim() === '';
  if (encoded.trim() === '') {
    $('code-source').value = '';
    return;
  }

  let decoded;
  try {
    decoded = decodeCodeBlock(encoded);
  } catch {
    renderMessage(
      output,
      'error',
      'This is not text as a quiz file writes it. Look for\n' +
        '  - a double quote without a backslash before it (write \\"),\n' +
        '  - a single backslash (write \\\\, or \\n for a line break),\n' +
        '  - a real line break (write \\n).',
    );
    return;
  }

  $('code-source').value = decoded.code;
  if (decoded.language === null) {
    renderMessage(output, 'info', 'This text has no code block (```); the upper box shows all of it.');
    return;
  }
  const warning = selectLanguage(decoded.language);
  if (warning) renderMessage(output, 'warning', warning);
  if (decoded.blocks > 1) {
    renderMessage(output, 'info', `This text has ${decoded.blocks} code blocks; the upper box shows the first.`);
  }
}

async function copyEncoded() {
  const output = $('code-output');
  output.replaceChildren();
  try {
    await navigator.clipboard.writeText($('code-encoded').value);
    renderMessage(output, 'ok', 'Copied.');
  } catch {
    $('code-encoded').select();
    renderMessage(output, 'warning', 'The browser refused clipboard access — press Ctrl+C / ⌘C to copy the selection.');
  }
}

/* ----------------------------------------------------------------- formulas */

/*
 * The same two-box arrangement as the code tool, for text with LaTeX. The
 * reading direction is the useful one when something is wrong: decodeText
 * reads a backslash that can only have been meant for LaTeX as LaTeX and
 * reports it, so the upper box shows what the author meant and "Correct the
 * backslashes" rewrites the lower box from it.
 */

function encodeFormulas() {
  const output = $('math-output');
  const text = $('math-source').value;
  output.replaceChildren();
  $('math-fix').hidden = true;
  $('math-encoded').value = text === '' ? '' : encodeText(text);
  $('math-copy').disabled = text === '';

  const { unclosed, doubled } = adviseOnText(text);
  if (unclosed) {
    renderMessage(output, 'warning', 'A formula has no closing $; Quizzy would show it as plain text.');
  }
  if (doubled) {
    renderMessage(
      output,
      'warning',
      `${doubled} has two backslashes. In this box, write formulas as in LaTeX, with one;\n` +
        'text copied from a quiz file goes in the lower box.',
    );
  }
}

function decodeFormulas() {
  const output = $('math-output');
  const encoded = $('math-encoded').value;
  output.replaceChildren();
  $('math-fix').hidden = true;
  $('math-copy').disabled = encoded.trim() === '';
  if (encoded.trim() === '') {
    $('math-source').value = '';
    return;
  }

  let decoded;
  try {
    decoded = decodeText(encoded);
  } catch {
    renderMessage(
      output,
      'error',
      'This is not text as a quiz file writes it. Look for\n' +
        '  - a double quote without a backslash before it (write \\"),\n' +
        '  - a real line break (write \\n).',
    );
    return;
  }

  $('math-source').value = decoded.text;
  if (decoded.lost.length > 0) {
    const commands = [...new Set(decoded.lost)].join(' ');
    renderMessage(
      output,
      'warning',
      `Written with one backslash: ${commands}\n` +
        'A quiz file needs two, or the formula is shown wrongly.',
    );
    $('math-fix').hidden = false;
  }
}

function fixFormulas() {
  // Pasted with its quotes, given back with them: it goes straight back into the file.
  const quoted = /^\s*".*"\s*$/s.test($('math-encoded').value);
  const encoded = encodeText($('math-source').value);
  $('math-encoded').value = quoted ? `"${encoded}"` : encoded;
  $('math-fix').hidden = true;
  $('math-output').replaceChildren();
  renderMessage($('math-output'), 'ok', 'Corrected. Copy the lower box back into your quiz file.');
}

async function copyFormulas() {
  const output = $('math-output');
  // Keep a warning about missing backslashes in view; replace only an earlier "Copied."
  output.querySelectorAll('.message--ok').forEach((message) => message.remove());
  try {
    await navigator.clipboard.writeText($('math-encoded').value);
    renderMessage(output, 'ok', 'Copied.');
  } catch {
    $('math-encoded').select();
    renderMessage(output, 'warning', 'The browser refused clipboard access — press Ctrl+C / ⌘C to copy the selection.');
  }
}

/* --------------------------------------------------------------------- init */

/**
 * Without a secure context `crypto.subtle` does not exist, so encryption and
 * secret generation cannot work. Say that once, plainly, instead of letting the
 * buttons fail with a TypeError. Validation needs no crypto and stays enabled.
 */
function applySecureContextState() {
  if (window.isSecureContext) return;

  $('insecure-context').hidden = false;
  for (const id of ['encrypt-run', 'secret-run', 'secret-copy']) {
    $(id).disabled = true;
  }
}

$('validate-run').addEventListener('click', runValidation);
$('encrypt-run').addEventListener('click', runEncryption);
$('secret-run').addEventListener('click', runSecretGeneration);
$('secret-copy').addEventListener('click', copySecret);
$('code-source').addEventListener('input', encodeSource);
$('code-language').addEventListener('change', encodeSource);
$('code-encoded').addEventListener('input', decodeEncoded);
$('code-copy').addEventListener('click', copyEncoded);
$('math-source').addEventListener('input', encodeFormulas);
$('math-encoded').addEventListener('input', decodeFormulas);
$('math-fix').addEventListener('click', fixFormulas);
$('math-copy').addEventListener('click', copyFormulas);
$('iterations').textContent = PBKDF2_ITERATIONS.toLocaleString('en');
applySecureContextState();
