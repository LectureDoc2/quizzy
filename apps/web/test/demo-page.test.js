/**
 * The demo page and its quizzes, checked against the rules for them in
 * AGENTS.md ("Keep the demo page current").
 *
 * The page (src/demo.html) names its quizzes; the quizzes themselves are the
 * files in demo-quizzes/, which js/demo.js loads into <ld-quiz> elements and
 * which visitors can download. So the rules are checked on the files the page
 * names: every live way of running a quiz has a demo with every question type,
 * no demo is longer than eight questions, the first one is simple, the graded
 * ones are encrypted with the password the page gives, and the overview table
 * says what the quizzes really contain.
 *
 * Whether the facts in a quiz are right, no test can tell; AGENTS.md asks for
 * every answer to be checked, and every code example to be run.
 *
 * test/browser/demo-page.test.js loads the page in a browser and plays every
 * demo on a phone.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { decryptAESGCMPBKDF } from '@lecturedoc2/libcrypto';
import { validateQuiz } from '@quizzy/core/quiz-validator.js';
import { prepareQuiz } from '@quizzy/server/quiz-pipeline.js';
import { checkAuthoring } from '@quizzy/core/quiz-authoring-advice.js';
import { checkSecret } from '@quizzy/core/quiz-secret-advice.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..');
const DEMO_QUIZZES = join(WEB, 'demo-quizzes');
const page = readFileSync(join(WEB, 'src', 'demo.html'), 'utf8');

/** Where the build publishes demo-quizzes/; see build.js. */
const PUBLISHED_AT = '/demo-quizzes/';

const MAX_QUESTIONS = 8;
const QUESTION_TYPES = ['multiple-choice', 'short-answer', 'estimation', 'ordering'];

/**
 * The ways of running a live quiz that need a demo each, by their settings.
 * Self-study has none: the practice page is its demonstration.
 */
const MODES = {
  'default settings': { mode: 'live', recordResults: 'none', leaderboard: 'complete', showCorrectAnswers: false },
  'check during a lecture': { mode: 'live', recordResults: 'none', leaderboard: 'complete', showCorrectAnswers: true },
  'check during a lecture, names by consent': { mode: 'live', recordResults: 'named', leaderboard: 'complete', showCorrectAnswers: true },
  'bonus points': { mode: 'live', recordResults: 'all', leaderboard: 'rank-only', showCorrectAnswers: true },
  'lecturer-driven exam': { mode: 'live', recordResults: 'all', leaderboard: 'none', showCorrectAnswers: false },
  'student-driven exam': { mode: 'exam', recordResults: 'all', leaderboard: 'none', showCorrectAnswers: true },
};

/** A quiz's settings, with the defaults filled in. */
const settings = (quiz) => ({
  mode: quiz.mode ?? 'live',
  recordResults: quiz.recordResults ?? (quiz.mode === 'exam' ? 'all' : 'none'),
  leaderboard: quiz.leaderboard ?? (quiz.mode === 'exam' ? 'none' : 'complete'),
  showCorrectAnswers: quiz.showCorrectAnswers ?? false,
});

const attribute = (html, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(html)?.[1];
const fileName = (url) => url.slice(PUBLISHED_AT.length);

/** The demos, in the order of the page: `{ id, html, file, encrypted, quiz, text, ... }`. */
const demos = [...page.matchAll(/<section class="section demo" id="([^"]+)">([\s\S]*?)<\/section>/g)]
  .map(([, id, html]) => {
    const slot = /<div class="demo-quiz"([^>]*)>/.exec(html)?.[1] ?? '';
    const url = attribute(slot, 'data-quiz') ?? '';
    const encrypted = /\sdata-encrypted\b/.test(slot);
    const file = encrypted ? fileName(url).replace(/\.encrypted\.txt$/, '.json') : fileName(url);
    const text = readFileSync(join(DEMO_QUIZZES, file), 'utf8');
    return {
      id,
      html,
      url,
      file,
      encrypted,
      text,
      quiz: JSON.parse(text),
      ai: attribute(html, 'data-ai'),
      password: /<p class="password">Password: <code>([^<]+)<\/code><\/p>/.exec(html)?.[1],
      downloads: [...html.matchAll(/<a href="([^"]+)" download>/g)].map(([, href]) => href),
    };
  });

/* --------------------------------------------- what a quiz contains */

const choices = (quiz) => quiz.questions.filter((q) => q.type === 'multiple-choice');
const shortAnswers = (quiz) => quiz.questions.filter((q) => q.type === 'short-answer');
const estimations = (quiz) => quiz.questions.filter((q) => q.type === 'estimation');
const answersOf = (question) => question.options ?? [];

/** Formulas, outside code: `$…$`, `$$…$$`, `\(…\)` or `\[…\]`. */
const hasMath = (html) =>
  /\$|\\\(|\\\[/.test(html.replace(/```[\s\S]*?```/g, '').replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, ''));
const hasCode = (html) => /```|<code\b/.test(html);
const hasPicture = (html) => /<svg\b/.test(html);

const inQuestions = (test) => (quiz) => quiz.questions.some((q) => test(q.text));
const inAnswers = (test) => (quiz) => quiz.questions.some((q) => answersOf(q).some(test));

/**
 * The rows of the overview table, by their data-feature: what a demo's cell
 * must say. A setting is its value; anything else is ✓ or empty.
 */
const FEATURES = {
  mode: (quiz) => settings(quiz).mode,
  recordResults: (quiz) => settings(quiz).recordResults,
  leaderboard: (quiz) => settings(quiz).leaderboard,
  showCorrectAnswers: (quiz) => String(settings(quiz).showCorrectAnswers),
  encrypted: (quiz, demo) => demo.encrypted,
  'question-order': (quiz) => settings(quiz).mode === 'exam',
  'order-rules': (quiz) => quiz.questions.some((q) => q.after !== undefined),
  'mc-one': (quiz) => choices(quiz).some((q) => q.correctIndices.length === 1),
  'mc-several': (quiz) => choices(quiz).some((q) => q.correctIndices.length > 1 && q.correctIndices.length < q.options.length),
  'mc-all': (quiz) => choices(quiz).some((q) => q.correctIndices.length === q.options.length),
  'mc-none': (quiz) => choices(quiz).some((q) => q.correctIndices.length === 0),
  'mc-random-order': (quiz) => choices(quiz).some((q) => q.randomOrder === true),
  'sa-fuzzy': (quiz) => shortAnswers(quiz).some((q) => (q.match ?? 'fuzzy') === 'fuzzy'),
  'sa-strict': (quiz) => shortAnswers(quiz).some((q) => q.match === 'strict'),
  'sa-exact': (quiz) => shortAnswers(quiz).some((q) => q.match === 'exact'),
  'sa-ignore-spaces': (quiz) => shortAnswers(quiz).some((q) => q.ignoreSpacesAround !== undefined),
  'sa-several-answers': (quiz) => shortAnswers(quiz).some((q) => q.acceptedAnswers.length > 1),
  'est-ranked': (quiz) => estimations(quiz).some((q) => q.bands === undefined),
  'est-bands': (quiz) => estimations(quiz).some((q) => q.bands !== undefined),
  ordering: (quiz) => quiz.questions.some((q) => q.type === 'ordering'),
  'math-question': inQuestions(hasMath),
  'math-answer': inAnswers(hasMath),
  'code-question': inQuestions(hasCode),
  'code-answer': inAnswers(hasCode),
  'picture-question': inQuestions(hasPicture),
  'picture-answer': inAnswers(hasPicture),
};

const cell = (value) => (value === true ? '✓' : value === false ? '' : value);

/* ------------------------------------------------------------ tests */

test('the page has its demos, each with a quiz file of its own', () => {
  assert.ok(demos.length >= Object.keys(MODES).length, `only ${demos.length} demos found`);
  for (const demo of demos) {
    assert.ok(demo.url.startsWith(PUBLISHED_AT), `${demo.id}: ${demo.url} is not under ${PUBLISHED_AT}`);
    assert.ok(existsSync(join(DEMO_QUIZZES, fileName(demo.url))), `${demo.id}: ${demo.url} does not exist`);
  }
  assert.strictEqual(new Set(demos.map((demo) => demo.file)).size, demos.length, 'two demos share a quiz');
  // Nothing in demo-quizzes/ that the page does not use.
  const used = new Set(demos.flatMap((demo) => [demo.file, fileName(demo.url)]));
  assert.deepStrictEqual(readdirSync(DEMO_QUIZZES).filter((name) => !used.has(name)), [],
    'files in demo-quizzes/ that no demo uses');
  // The build publishes the directory where the page looks for it.
  assert.match(readFileSync(join(WEB, 'build.js'), 'utf8'), /\["demo-quizzes", "app\/demo-quizzes"\]/);
});

test('every demo quiz is valid, renders as written, and draws no advice', () => {
  for (const { file, quiz } of demos) {
    assert.deepStrictEqual(validateQuiz(quiz).errors, [], `${file}: not a valid quiz`);
    const prepared = prepareQuiz(quiz);
    assert.ok(prepared.valid, `${file}: rejected by the pipeline`);
    assert.deepStrictEqual(prepared.warnings, [], `${file}: the pipeline warns`);
    assert.deepStrictEqual(prepareQuiz(quiz, { practice: true }), prepared, `${file}: practice mode changes it`);
    assert.deepStrictEqual(checkAuthoring(quiz), [], `${file}: the check gives advice`);
    assert.deepStrictEqual(checkSecret(quiz), [], `${file}: the check warns about the secret`);
  }
});

test(`every demo has every question type, and at most ${MAX_QUESTIONS} questions`, () => {
  for (const { file, quiz } of demos) {
    assert.ok(quiz.questions.length <= MAX_QUESTIONS, `${file}: ${quiz.questions.length} questions`);
    const types = new Set(quiz.questions.map((q) => q.type));
    assert.deepStrictEqual(QUESTION_TYPES.filter((type) => !types.has(type)), [], `${file}: question types missing`);
  }
});

test('every live way of running a quiz has a demo', () => {
  for (const [mode, expected] of Object.entries(MODES)) {
    assert.ok(demos.some(({ quiz }) => isDeepStrictEqual(settings(quiz), expected)), `no demo for ${mode}`);
  }
});

test('the first demo is a simple quiz', () => {
  const [first] = demos;
  assert.strictEqual(first.encrypted, false, `${first.file}: encrypted`);
  for (const key of Object.keys(MODES['default settings'])) {
    assert.ok(!(key in first.quiz), `${first.file}: sets ${key}; the first demo uses the defaults`);
  }
  for (const feature of ['math-question', 'math-answer', 'code-question', 'code-answer', 'picture-question', 'picture-answer']) {
    assert.strictEqual(FEATURES[feature](first.quiz), false, `${first.file}: ${feature}; the first demo is plain text`);
  }
});

test('graded demos are encrypted, with the password the page gives', async () => {
  for (const demo of demos) {
    if (settings(demo.quiz).recordResults === 'all') {
      assert.ok(demo.encrypted, `${demo.file}: a graded demo, not encrypted`);
    }
    if (!demo.encrypted) continue;
    assert.ok(demo.password, `${demo.id}: the page gives no password`);
    const blob = readFileSync(join(DEMO_QUIZZES, fileName(demo.url)), 'utf8').trim();
    // Exactly the file offered for download: re-encrypt after every change.
    assert.strictEqual(await decryptAESGCMPBKDF(blob, demo.password), demo.text,
      `${fileName(demo.url)} is not ${demo.file} encrypted with "${demo.password}"`);
  }
});

test('formulas, code and pictures each appear in a question and in an answer', () => {
  for (const kind of ['math', 'code', 'picture']) {
    assert.ok(demos.some(({ quiz }) => FEATURES[`${kind}-question`](quiz) && FEATURES[`${kind}-answer`](quiz)),
      `no demo with ${kind} in a question and in its answers`);
  }
});

test('every demo says who wrote it, and names the AI that did', () => {
  for (const demo of demos) {
    assert.ok(demo.quiz.author, `${demo.file}: no author`);
    if (demo.ai === undefined) {
      assert.doesNotMatch(demo.quiz.author, /\bAI\b/, `${demo.file}: written with an AI, but the page does not say so`);
    } else {
      assert.ok(demo.ai.trim(), `${demo.id}: the AI tag names no AI`);
      assert.ok(demo.quiz.author.includes(demo.ai), `${demo.file}: the author note does not name ${demo.ai}`);
      assert.match(demo.html, new RegExp(`class="tag tag--ai"[^>]*>AI-generated: ${demo.ai}<`), `${demo.id}: no visible AI tag`);
    }
  }
});

test('every demo can be downloaded unencrypted', () => {
  for (const demo of demos) {
    assert.ok(demo.downloads.includes(`${PUBLISHED_AT}${demo.file}`), `${demo.id}: no download of ${demo.file}`);
    if (demo.encrypted) assert.ok(demo.downloads.includes(demo.url), `${demo.id}: no download of ${demo.url}`);
  }
});

test('the overview table says what each demo contains', () => {
  const table = /<table class="matrix"[\s\S]*?<\/table>/.exec(page)?.[0];
  assert.ok(table, 'no overview table');
  const columns = [...table.matchAll(/<th scope="col" data-demo="([^"]+)">/g)].map(([, id]) => id);
  assert.deepStrictEqual(columns, demos.map((demo) => demo.id), 'the columns are not the demos, in order');

  const rows = [...table.matchAll(/<tr data-feature="([^"]+)">([\s\S]*?)<\/tr>/g)];
  assert.deepStrictEqual(rows.map(([, feature]) => feature), Object.keys(FEATURES), 'the rows are not the features');
  for (const [, feature, html] of rows) {
    const cells = [...html.matchAll(/<td>([^<]*)<\/td>/g)].map(([, text]) => text);
    const expected = demos.map((demo) => cell(FEATURES[feature](demo.quiz, demo)));
    assert.deepStrictEqual(cells, expected, `row ${feature}`);
  }
});

test('the page links within itself, names every demo in its contents, and points to practice', () => {
  const ids = new Set([...page.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id));
  for (const [, target] of page.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(ids.has(target), `#${target} has no element with that id`);
  }
  const contents = /<nav class="toc"[\s\S]*?<\/nav>/.exec(page)[0];
  for (const { id } of demos) assert.match(contents, new RegExp(`href="#${id}"`), `${id} is not in the contents`);
  assert.match(page, /href="\/practice\.html"/, 'no link to the practice page');
});

test('every quiz on the page is a demo: no upload box, no quiz in the markup', () => {
  const markup = page.replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(markup, /<ld-quiz\b/, 'an <ld-quiz> in the markup; demos are loaded from demo-quizzes/');
  assert.strictEqual([...page.matchAll(/<div class="demo-quiz"/g)].length, demos.length, 'a quiz outside a demo section');
});

test('the page has no inline styles or scripts', () => {
  assert.doesNotMatch(page, /<script(?![^>]*\bsrc=)[^>]*>/, 'an inline script');
  assert.doesNotMatch(page, /<style\b|\sstyle="/, 'an inline style');
});
