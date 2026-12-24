/**
 * The documentation for quiz authors, checked against the code it documents.
 *
 * Lecturers copy the examples on /documentation.html, and AI assistants copy
 * the ones in /quizzy-system-prompt.md. An example that no longer passes the
 * validator, or that the render pipeline quietly changes (a sanitizer warning,
 * an unknown code language), would teach the wrong format to exactly the
 * people who cannot tell. So every example is run through the same
 * `prepareQuiz` the server applies when it opens a room.
 *
 * The page also hosts the authoring tools, whose script looks up its elements
 * by id; a rewrite of the page that drops one would break a tool silently.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { check } from '../../../packages/cli/src/practice-check.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateQuiz } from '@quizzy/core/quiz-validator.js';
import { prepareQuiz } from '@quizzy/server/quiz-pipeline.js';
import { buildPracticeCatalog } from '@quizzy/server/practice-catalog.js';
import { checkAuthoring } from '@quizzy/core/quiz-authoring-advice.js';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const page = readFileSync(join(WEB, 'documentation.html'), 'utf8');
const prompt = readFileSync(join(WEB, 'quizzy-system-prompt.md'), 'utf8');
const toolsScript = readFileSync(join(WEB, 'js', 'quiz-tools.js'), 'utf8');

/** The page's examples: `{ kind, label, text }`. */
const snippets = [...page.matchAll(
  /<script type="application\/json" class="snippet"([^>]*)>([\s\S]*?)<\/script>/g,
)].map(([, attributes, text]) => ({
  file: /data-file="([^"]+)"/.exec(attributes)?.[1],
  kind: /data-kind="([^"]+)"/.exec(attributes)?.[1],
  label: /data-label="([^"]+)"/.exec(attributes)?.[1] ?? '(no label)',
  text,
}));

/** The system prompt's `json` code blocks, including indented ones. */
const promptBlocks = [...prompt.matchAll(/^( *)```json\n([\s\S]*?)\n\1```$/gm)].map(([, , text]) => text);

/** Enough other questions that an exam has plenty of different orders. */
const FILLER = [
  { type: 'multiple-choice', text: 'Filler 1', options: ['A', 'B', 'C'], correctIndices: [0], randomOrder: true },
  { type: 'multiple-choice', text: 'Filler 2', options: ['A', 'B', 'C'], correctIndices: [0, 1], randomOrder: true },
  { type: 'short-answer', text: 'Filler 3', acceptedAnswers: ['tree'] },
  { type: 'ordering', text: 'Filler 4', options: ['one', 'two', 'three'] },
  { type: 'estimation', text: 'Filler 5', correctAnswer: 4, bands: [{ within: 10, points: 100 }] }
];

/** Part of a student-driven exam: its settings, or a list of some of its questions. */
const isExamPart = (value) => Array.isArray(value) || (value.mode === 'exam' && !('questions' in value));

/** A question alone is checked as the only question of a quiz, part of an exam as part of one. */
function asQuiz(value) {
  if (Array.isArray(value)) return { mode: 'exam', examMinutes: 45, questions: [...value, ...FILLER] };
  if (isExamPart(value)) return { ...value, questions: FILLER };
  return 'questions' in value ? value : { questions: [value] };
}

/**
 * Valid, nothing in it is changed or dropped on the way to a room, and the
 * check on the documentation page has no advice for it: an example that the
 * page's own tool warns about teaches the very thing the warning is for.
 */
function assertUsable(quiz, where) {
  const structure = validateQuiz(quiz);
  assert.deepStrictEqual(structure.errors, [], `${where}: not a valid quiz`);
  const prepared = prepareQuiz(quiz);
  assert.ok(prepared.valid, `${where}: rejected by the pipeline`);
  assert.deepStrictEqual(prepared.warnings, [], `${where}: the pipeline warns`);
  assert.deepStrictEqual(prepareQuiz(quiz, { practice: true }), prepared, `${where}: practice mode changes it`);
  assert.deepStrictEqual(checkAuthoring(quiz), [], `${where}: the check gives advice`);
}

/** An entry of the practice catalog, which describes a quiz, is not one itself. */
const isCatalogEntry = (value) => 'file' in value;

/** The server takes it and warns about nothing, and it shows every property there is. */
async function assertUsableEntry(entry, where) {
  const quiz = { title: 'T', questions: [{ type: 'estimation', text: 'How many?', correctAnswer: 4 }] };
  const { catalog, errors, warnings } = await buildPracticeCatalog({ quizzes: [entry] }, () => quiz, { prepareQuiz });
  assert.deepStrictEqual([errors, warnings], [[], []], where);
  for (const [name, value] of Object.entries(catalog.publicList()[0])) {
    assert.ok(value !== null && value.length !== 0, `${where}: does not show ${name}`);
  }
}

test('the page has examples of every kind it renders', () => {
  assert.ok(snippets.length >= 8, `only ${snippets.length} examples found`);
  for (const { kind, label } of snippets) {
    assert.ok(['quiz', 'question', 'fragment'].includes(kind), `${label}: unknown data-kind "${kind}"`);
  }
  assert.ok(snippets.some(({ kind }) => kind === 'quiz'), 'no complete quiz');
  assert.strictEqual(snippets.filter(({ text }) => isExamPart(JSON.parse(text))).length, 2, 'the parts of an exam');
});

test('every example on the page works as written', async () => {
  for (const { kind, label, text } of snippets) {
    let value;
    assert.doesNotThrow(() => { value = JSON.parse(text); }, `${label}: not valid JSON`);
    if (isCatalogEntry(value)) await assertUsableEntry(value, label);
    if (kind === 'fragment') {
      if (isExamPart(value)) assertUsable(asQuiz(value), label);
      continue;
    }
    if (kind === 'quiz') assert.ok(Array.isArray(value.questions), `${label}: a quiz needs questions`);
    else assert.ok(!('questions' in value), `${label}: a question, not a quiz`);
    assertUsable(asQuiz(value), label);
  }
});

test('the downloadable self-study quiz passes publication with either documented entry', async (t) => {
  const pageEntry = snippets.map(s => JSON.parse(s.text)).find(isCatalogEntry);
  const promptEntry = promptBlocks.map(text => JSON.parse(text)).find(isCatalogEntry);
  const download = snippets.find(s => s.kind === 'quiz' && s.file === pageEntry.file);
  assert.ok(download, `missing quiz download for ${pageEntry.file}`);
  const dir = mkdtempSync(join(tmpdir(), 'quizzy-doc-practice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, download.file), download.text);
  for (const entry of [pageEntry, promptEntry]) {
    writeFileSync(join(dir, 'practice.json'), JSON.stringify({ quizzes: [entry] }));
    const { errors, warnings, count } = await check(dir);
    assert.deepEqual({ errors, warnings, count }, { errors: [], warnings: [], count: 1 });
  }
});

test('the picture example keeps its drawing', () => {
  const svg = snippets.find(({ text }) => text.includes('<svg'));
  assert.ok(svg, 'no SVG example');
  const prepared = prepareQuiz(asQuiz(JSON.parse(svg.text)));
  assert.match(prepared.quiz.questions[0].text, /<svg [^>]*viewBox='0 0 130 100'[\s\S]*<\/svg>/);
});

test('every example in the system prompt works as written', async () => {
  assert.ok(promptBlocks.length >= 5, `only ${promptBlocks.length} json blocks found`);
  for (const [index, text] of promptBlocks.entries()) {
    const where = `quizzy-system-prompt.md, json block ${index + 1}`;
    let value;
    assert.doesNotThrow(() => { value = JSON.parse(text); }, `${where}: not valid JSON`);
    if (isCatalogEntry(value)) await assertUsableEntry(value, where);
    else assertUsable(asQuiz(value), where);
  }
  assert.ok(promptBlocks.some((text) => isCatalogEntry(JSON.parse(text))), 'no catalog entry');
});

test('every link within the page has a target', () => {
  const ids = new Set([...page.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id));
  for (const [, target] of page.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(ids.has(target), `#${target} has no element with that id`);
  }
});

test('the page has every element the tools look up', () => {
  const needed = [...toolsScript.matchAll(/\$\('([^']+)'\)/g)].map(([, id]) => id);
  assert.ok(needed.length > 10, 'quiz-tools.js no longer uses $(id); update this test');
  for (const id of new Set(needed)) {
    assert.ok(page.includes(` id="${id}"`), `documentation.html lacks #${id}, which quiz-tools.js needs`);
  }
});

test('the page cannot talk to any server, because the tools handle a password', () => {
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)?.[1];
  assert.ok(policy, 'no CSP');
  assert.match(policy, /connect-src 'none'/);
  assert.match(policy, /script-src 'self';/);
  assert.doesNotMatch(page, /<script(?![^>]*\b(?:src=|type="application\/json"))[^>]*>/, 'an inline script');
  assert.doesNotMatch(page, /<style\b|\sstyle="/, 'an inline style');
});
