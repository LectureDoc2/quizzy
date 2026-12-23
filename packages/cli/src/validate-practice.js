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
 * On top of that it finds what the server does not mind, but the author would:
 *
 *   - Information without effect is an error: a JSON file no catalog lists, a
 *     property Quizzy does not know, or one given twice. Its author believes to
 *     have told the students something.
 *   - Information that is missing is a warning: an entry without a lecturer,
 *     say, or a quiz that never shows the correct answers. Writing `null` (in a
 *     quiz, `false`) says that this is intended.
 *   - The advice of `pnpm validate` on how a quiz is written is a warning, too.
 *     Only the one about a missing `secret` is left out: nobody presents these.
 *
 * In a GitHub workflow, each finding is also attached to its file, so that it
 * is shown in the pull request, and all are written to the page of the run: a
 * warning on a check that passed would not be found in a log.
 *
 * Exit codes: 0 everything can be used, 1 something cannot, 2 the tool was
 * invoked wrongly.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { locateJsonPath } from '@quizzy/core/json-location.js';
import { CATALOG, check, readJson } from './practice-check.js';

/** Messages quote quizzes, so on a web page they are text, never markup. */
const preformatted = (messages) =>
  `<pre>${messages.join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>\n`;

/** What a finding is about. It starts with its file, unless that is the main catalog. */
function placeOf(message) {
  const [, file = CATALOG, line, entry] =
    /^(?:"?([\w./-]+\.json)"?[,:] )?(?:line (\d+)|entry (\d+))?/.exec(message);
  return { file, line, entry };
}

/** A finding as a command to GitHub, which then shows it at that place of the pull request. */
function annotation(level, message, directory) {
  const { file, line, entry } = placeOf(message);
  const text = entry && readJson(join(directory, file))?.text;
  const at = line ?? (text && locateJsonPath(text, ['quizzes', entry - 1])?.line);
  const escaped = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return `::${level} file=${file}${at ? `,line=${at}` : ''}::${escaped}`;
}

/**
 * Puts the findings about files this pull request changes first: GitHub shows
 * ten of a kind, and its author has no use for those about older quizzes. What
 * a workflow checks out is the pull request merged into its target, HEAD^1.
 */
function changedFirst(messages, directory) {
  const { stdout } = spawnSync('git', ['-C', directory, 'diff', '--name-only', 'HEAD^1', 'HEAD'], { encoding: 'utf8' });
  const changed = new Set((stdout ?? '').split('\n'));
  const isChanged = (message) => changed.has(placeOf(message).file);
  return [...messages.filter(isChanged), ...messages.filter((message) => !isChanged(message))];
}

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

const onGitHub = process.env.GITHUB_ACTIONS === 'true';
const inOrder = (messages) =>
  onGitHub && process.env.GITHUB_EVENT_NAME === 'pull_request' ? changedFirst(messages, args[0]) : messages;
const [errors, warnings] = [result.errors, result.warnings].map(inOrder);
const { count } = result;
const verdict = errors.length > 0
  ? `✗ ${errors.length} problem${errors.length === 1 ? '' : 's'} to fix`
  : `✓ ${count} practice quiz${count === 1 ? '' : 'zes'} can be used` +
    (warnings.length > 0 ? `, ${warnings.length} thing${warnings.length === 1 ? '' : 's'} worth a look` : '');

const print = (level, mark, message) => onGitHub ? annotation(level, message, args[0]) : `${mark} ${message}`;

for (const error of errors) console.error(print('error', '✗', error));
for (const warning of warnings) console.warn(print('warning', '!', warning));
(errors.length > 0 ? console.error : console.log)(verdict);

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    `## ${verdict}\n`,
    ...(errors.length > 0 ? [preformatted(errors)] : []),
    ...(warnings.length > 0 ? ['### Worth a look\n', preformatted(warnings)] : [])
  ].join('\n'));
}
process.exitCode = errors.length > 0 ? 1 : 0;
