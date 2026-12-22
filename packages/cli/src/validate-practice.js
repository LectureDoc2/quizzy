#!/usr/bin/env node
/**
 * Checks a whole collection of practice quizzes, the way a server that follows
 * its repository will: the catalogs, every quiz they list, and the files
 * themselves (see packages/quiz-core/src/practice-files.js).
 *
 * Usage:  pnpm validate-practice <directory>
 *
 * The directory holds the main catalog, `practice.json`. The files the server
 * would take are copied to a temporary directory and loaded from there by the
 * server's own code, so whatever would be missing or refused there is missing
 * or refused here.
 *
 * One thing the server does not mind is an error here: a JSON file no catalog
 * lists. In such a directory that is a quiz somebody believes to have published.
 *
 * In a GitHub workflow the result is also written to the page of the run, for
 * authors who would never find it in a log.
 *
 * Exit codes: 0 everything can be used, 1 something cannot, 2 the tool was
 * invoked wrongly.
 */
import { appendFileSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { selectPracticeFiles, REGULAR_FILE_MODE } from '@quizzy/core/practice-files.js';
import { loadPracticeCatalog } from '@quizzy/server/practice-catalog.js';

const CATALOG = 'practice.json';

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
    const mode = stats.isFile() ? REGULAR_FILE_MODE : stats.isSymbolicLink() ? '120000' : 'other';
    entries.push({ path, mode, size: stats.size });
  }
  return entries;
}

/** @returns {Promise<{errors: string[], warnings: string[], count: number}>} */
async function check(directory) {
  const { files, problems } = selectPracticeFiles(listFiles(directory));
  // Without the files refused here, every catalog naming one would fail as
  // well, and bury the reason.
  if (problems.length > 0) return { errors: problems, warnings: [], count: 0 };

  const copy = mkdtempSync(join(tmpdir(), 'quizzy-validate-practice-'));
  try {
    for (const { path } of files) {
      mkdirSync(join(copy, dirname(path)), { recursive: true });
      copyFileSync(join(directory, path), join(copy, path));
    }
    const { catalog, errors, warnings, missing, files: listed } = await loadPracticeCatalog(join(copy, CATALOG));
    if (missing) return { errors: [`there is no ${CATALOG} in ${directory}.`], warnings: [], count: 0 };

    const unlisted = files.map(({ path }) => path).filter((path) => !listed.includes(path));
    return {
      errors: [
        ...errors,
        ...unlisted.map((path) => basename(path) === 'catalog.json'
          ? `${path}: not in use. Add it to "include" in ${CATALOG}.`
          : `${path}: no catalog lists this file, so nobody would see it. Add an entry for it.`)
      ],
      warnings,
      count: catalog.size
    };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** Messages quote quizzes, so on a web page they are text, never markup. */
const preformatted = (messages) =>
  `<pre>${messages.join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>\n`;

const args = process.argv.slice(2);
if (args.length !== 1 || args[0].startsWith('-')) {
  console.error('Usage: pnpm validate-practice <directory>');
  console.error(`       the directory holds ${CATALOG} and the quizzes it lists`);
  process.exit(2);
}

let result;
try {
  result = await check(args[0]);
} catch (err) {
  result = { errors: [`cannot be checked: ${err.message}`], warnings: [], count: 0 };
}

const { errors, warnings, count } = result;
const verdict = errors.length > 0
  ? `✗ ${errors.length} problem${errors.length === 1 ? '' : 's'} to fix`
  : `✓ ${count} practice quiz${count === 1 ? '' : 'zes'} can be used`;

for (const error of errors) console.error(`✗ ${error}`);
for (const warning of warnings) console.warn(`! ${warning}`);
(errors.length > 0 ? console.error : console.log)(verdict);

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    `## ${verdict}\n`,
    ...(errors.length > 0 ? [preformatted(errors)] : []),
    ...(warnings.length > 0 ? ['### Worth a look\n', preformatted(warnings)] : [])
  ].join('\n'));
}
process.exitCode = errors.length > 0 ? 1 : 0;
