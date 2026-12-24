/** Shared by the author check and the publisher before switching releases. */
import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, normalize } from 'node:path';
import { repeatedNames } from '@quizzy/core/json-location.js';
import { checkAuthoring, checkIgnored } from '@quizzy/core/quiz-authoring-advice.js';
import { validateQuiz } from '@quizzy/core/quiz-validator.js';
import { selectPracticeFiles, REGULAR_FILE_MODE } from '@quizzy/core/practice-files.js';
import { loadPracticeCatalog } from '@quizzy/server/practice-catalog.js';
import { createRenderSandbox, renderOptionsFromEnv } from '@quizzy/server/render-sandbox.js';

export const CATALOG = 'practice.json';

/** The files below `directory`, described as git would; hidden ones are left out. */
function listFiles(directory, prefix = '') {
  const entries = [];
  for (const name of readdirSync(join(directory, prefix)).sort()) {
    if (name.startsWith('.')) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    const stats = lstatSync(join(directory, path));
    if (stats.isDirectory()) {
      entries.push(...listFiles(directory, path));
      continue;
    }
    // Not the executable bit: on a disk it says little about the one in git.
    const mode = stats.isFile()
      ? (stats.mode & 0o100 ? '100755' : REGULAR_FILE_MODE)
      : stats.isSymbolicLink() ? '120000' : 'other';
    entries.push({ path, mode, size: stats.size });
  }
  return entries;
}

/** What the practice page shows of a quiz, or lets students search by. */
const EXPECTED = ['category', 'description', 'lecturer', 'lecture', 'unit', 'keywords', 'language'];

/** The text and the value of a JSON file, or null: the loader has said why it cannot be read. */
export function readJson(path) {
  try {
    const text = readFileSync(path, 'utf8');
    return { text, value: JSON.parse(text) };
  } catch {
    return null;
  }
}

/** What the entries of a catalog leave out. Those the server skips have other problems. */
function missingInformation({ quizzes, defaults }, catalog) {
  return (Array.isArray(quizzes) ? quizzes : []).flatMap((entry, index) => {
    if (!catalog.get(entry?.id)) return [];
    const given = { ...defaults, ...entry };
    const missing = EXPECTED.filter((name) =>
      given[name] === undefined && !(name === 'unit' && (given.lecture ?? null) === null));
    if (missing.length === 0) return [];
    return [`entry ${index + 1} ("${entry.id}"): no ${missing.join(', no ')}. This helps students find the quiz. ` +
      `If there is nothing to say, write ${missing.map((name) => `"${name}": null`).join(', ')}.`];
  });
}

/** What is missing in a quiz that students play alone. */
function missingInQuiz(quiz) {
  return [
    ...(quiz.title === undefined ? ['no title, so students see the id of its entry instead.'] : []),
    ...(quiz.showCorrectAnswers === undefined
      ? ['showCorrectAnswers is not set, so students are told whether they were right, but never the ' +
        'correct answer. Set it to true, or to false if that is intended.']
      : [])
  ];
}

/** The findings in the files themselves, beyond what the loader reports. */
function review(directory, listed, catalog) {
  const main = readJson(join(directory, CATALOG));
  const included = [main?.value?.include ?? []].flat().filter((file) => typeof file === 'string');
  const catalogs = new Set([CATALOG, ...included.map((file) => normalize(file))]);
  const ignored = [];
  const warnings = [];
  for (const path of listed) {
    const { text, value } = readJson(join(directory, path)) ?? {};
    // `<path>, line 3: ...` or `<path>, entry 3 ...`, like the loader's messages.
    const at = (message) => `${path}${/^(?:line|entry) \d/.test(message) ? ',' : ':'} ${message}`;
    if (catalogs.has(path)) {
      if (text === undefined || value === null) continue;
      ignored.push(...repeatedNames(text).map(at));
      warnings.push(...missingInformation(value, catalog).map(at));
    } else if (validateQuiz(value).valid) {
      if (Object.hasOwn(value, 'secret')) {
        ignored.push(at('Remove "secret". Practice quizzes have no presenter.'));
      }
      const without = checkIgnored(value, text);
      ignored.push(...without.map(at));
      warnings.push(...[...missingInQuiz(value), ...checkAuthoring(value, text).filter((w) => !without.includes(w))].map(at));
    }
  }
  return { ignored, warnings };
}

/**
 * Renders the quizzes as the backend would, with the same settings (RENDER_SOCKET,
 * RENDER_TIMEOUT_MS, ...), so that both come to the same verdict.
 *
 * @returns {Promise<{errors: string[], warnings: string[], count: number, temporary: boolean}>}
 *   `temporary`: there are errors, and every one of them may be gone at the next
 *   try, without any change to the files.
 */
export async function check(directory) {
  const { files, problems } = selectPracticeFiles(listFiles(directory));
  // Without the files refused here, every catalog naming one would fail as
  // well, and bury the reason.
  if (problems.length > 0) return { errors: problems, warnings: [], count: 0, temporary: false };

  const copy = mkdtempSync(join(tmpdir(), 'quizzy-validate-practice-'));
  try {
    for (const { path } of files) {
      mkdirSync(join(copy, dirname(path)), { recursive: true });
      copyFileSync(join(directory, path), join(copy, path));
    }
    const { prepareQuiz } = createRenderSandbox(renderOptionsFromEnv());
    const { catalog, errors, warnings, ignored, temporary, stoppedEarly, missing, files: listed } =
      await loadPracticeCatalog(join(copy, CATALOG), { prepareQuiz });
    if (missing) return { errors: [`there is no ${CATALOG} in ${directory}.`], warnings: [], count: 0, temporary: false };

    if (!catalog.size && !errors.length) errors.push('empty practice catalog');
    const reviewed = review(copy, listed, catalog);
    // A loader that stopped early may just not have come to a file yet.
    const unlisted = stoppedEarly ? [] : files.map(({ path }) => path).filter((path) => !listed.includes(path));
    // What only a change to the files can mend.
    const lasting = [
      ...ignored,
      ...reviewed.ignored,
      ...unlisted.map((path) => basename(path) === 'catalog.json'
        ? `${path}: not in use. Add it to "include" in ${CATALOG}.`
        : `${path}: no catalog lists this file, so nobody would see it. Add an entry for it.`)
    ];
    return {
      errors: [...errors, ...lasting],
      warnings: [...warnings.filter((warning) => !ignored.includes(warning)), ...reviewed.warnings],
      count: catalog.size,
      temporary: temporary && lasting.length === 0
    };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
