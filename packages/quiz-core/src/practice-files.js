/**
 * Which files of a practice repository Quizzy uses, and what they must be like.
 *
 * Several people write to such a repository, and a server follows it without
 * anyone looking (see README.md, "Practice Mode"). So a file in it is treated
 * as untrusted input: only plain `.json` files of a sensible size and with a
 * plain name are ever copied. The practice catalog (practice-catalog.js) and
 * `pnpm validate-practice` use the same rules, so a repository that passes the
 * check is one the server accepts.
 *
 * Everything else -- the licence, a README, pictures, hidden directories such
 * as `.github` -- is of no use to Quizzy. It is not reported, and never copied.
 */

/** The same size a presenter may upload; see MAX_QUIZ_SIZE in server.js. */
export const MAX_PRACTICE_FILE_BYTES = 1024 * 1024;
/** 500 quizzes (the catalog's own limit) and the catalogs that list them. */
export const MAX_PRACTICE_FILES = 1000;
export const MAX_PRACTICE_TOTAL_BYTES = 32 * 1024 * 1024;

/** What git calls an ordinary file that is not executable. */
export const REGULAR_FILE_MODE = '100644';
const KINDS = {
  100755: 'is marked as executable',
  120000: 'is a symbolic link',
  160000: 'is a git submodule'
};

const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const MAX_PATH_LENGTH = 200;

/**
 * @param {{path: string, mode: string, size: number|null}[]} entries Every file
 *   of the repository: its path with `/` between directories, its git file
 *   mode, and its size in bytes -- null if it is known to be over the limit.
 * @returns {{files: {path: string}[], problems: string[]}} The entries Quizzy
 *   uses, and everything that is wrong with them. With any problem, the whole
 *   version must be refused.
 */
export function selectPracticeFiles(entries) {
  const files = [];
  const problems = [];
  let total = 0;

  for (const entry of entries) {
    const segments = entry.path.split('/');
    const climbs = segments.some((segment) => segment === '' || segment === '.' || segment === '..');
    const hidden = segments.some((segment) => segment.startsWith('.'));
    if (!climbs && (hidden || !entry.path.toLowerCase().endsWith('.json'))) continue;

    // Quoted: the name is whatever somebody called a file, line breaks included.
    const name = JSON.stringify(entry.path);
    if (climbs) {
      problems.push(`${name}: not a path inside the repository.`);
    } else if (entry.path.length > MAX_PATH_LENGTH || !segments.every((segment) => SEGMENT.test(segment))) {
      problems.push(`${name}: rename it. Names may only contain the letters a-z and A-Z, digits, "-", "_" ` +
        `and ".", and be at most ${MAX_PATH_LENGTH} characters long with their directories.`);
    } else if (entry.mode !== REGULAR_FILE_MODE) {
      problems.push(`${name}: ${KINDS[entry.mode] ?? 'is not an ordinary file'}; only ordinary files are allowed.`);
    } else if (entry.size === null || entry.size > MAX_PRACTICE_FILE_BYTES) {
      problems.push(`${name}: larger than ${MAX_PRACTICE_FILE_BYTES / 1024 / 1024} MB.`);
    } else {
      total += entry.size;
      files.push(entry);
    }
  }

  if (files.length > MAX_PRACTICE_FILES) {
    problems.push(`${files.length} JSON files; at most ${MAX_PRACTICE_FILES} are allowed.`);
  }
  if (total > MAX_PRACTICE_TOTAL_BYTES) {
    problems.push(`the JSON files are larger than ${MAX_PRACTICE_TOTAL_BYTES / 1024 / 1024} MB together.`);
  }
  return { files, problems };
}
