/**
 * `pnpm test`: runs the unit and integration tests with coverage, then
 * enforces the coverage gate.
 *
 * The gate: every line of the files in GATED is executed by some test. A line
 * only a crude failure can reach (a socket that vanished mid-send, a disk that
 * refused a write) may be excluded with Node's own directive, provided the
 * line above it says why:
 *
 *     // coverage: ws.send throws only on a socket that closed since the check
 *     /* node:coverage ignore next 3 *\/
 *
 * Every exception is listed on each run, so they stay visible.
 *
 *   node scripts/coverage.js                     all tests, gate enforced
 *   node scripts/coverage.js apps/server/test/rooms.test.js
 *                                                only these tests; gaps are
 *                                                listed but do not fail the run
 *
 * Paths are relative to the repository root, where the tests run.
 *
 * The report also goes to coverage/lcov.info (for genhtml or an editor).
 * Coverage is Node's built-in (V8) coverage: no dependency to vet.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LCOV = join(ROOT, 'coverage', 'lcov.info');

/** The unit and integration tests: every *.test.js directly in these directories. */
const TEST_DIRECTORIES = ['apps/server/test', 'apps/web/test', 'packages/quiz-core/test'];

/**
 * What the gate covers, relative to the repository root: the server, the code
 * it shares with the pages and the tools (packages/quiz-core), the one
 * component module the server imports, and the command-line tools for quiz
 * authors. The pages and the component are tested in the browser suite.
 */
const GATED_DIRECTORIES = ['apps/server/src', 'packages/quiz-core/src'];
const GATED_FILES = [
  'packages/ld-quiz/src/protocol.js',
  'tools/validate-quiz.js',
  'tools/encrypt-quiz.js'
];

function gatedFiles() {
  const files = [...GATED_FILES];
  for (const directory of GATED_DIRECTORIES) {
    for (const entry of readdirSync(join(ROOT, directory), { recursive: true })) {
      if (entry.endsWith('.js')) files.push(join(directory, entry));
    }
  }
  return files.sort();
}

function runTests(testFiles) {
  mkdirSync(dirname(LCOV), { recursive: true });
  const includes = gatedFiles().map((file) => `--test-coverage-include=${file}`);
  const { status, signal } = spawnSync(process.execPath, [
    '--test',
    '--experimental-test-coverage',
    ...includes,
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=lcov', `--test-reporter-destination=${LCOV}`,
    ...testFiles
  ], { cwd: ROOT, stdio: 'inherit' });
  return signal ? 1 : status;
}

/** lcov.info → Map(absolute path → { uncovered: [line], lines, hit, branches, branchesHit, functions, functionsHit }). */
function readLcov() {
  const records = new Map();
  let current;
  for (const line of readFileSync(LCOV, 'utf8').split('\n')) {
    const [key, value = ''] = line.split(/:(.*)/s);
    if (key === 'SF') {
      current = { uncovered: [], lines: 0, hit: 0, branches: 0, branchesHit: 0, functions: 0, functionsHit: 0 };
      records.set(resolve(ROOT, value), current);
    } else if (!current) {
      continue;
    } else if (key === 'DA') {
      const [number, count] = value.split(',').map(Number);
      if (count === 0) current.uncovered.push(number);
    } else if (key === 'LF') current.lines = Number(value);
    else if (key === 'LH') current.hit = Number(value);
    else if (key === 'BRF') current.branches = Number(value);
    else if (key === 'BRH') current.branchesHit = Number(value);
    else if (key === 'FNF') current.functions = Number(value);
    else if (key === 'FNH') current.functionsHit = Number(value);
  }
  return records;
}

/** [3, 4, 5, 9] → "3-5 9" */
function ranges(numbers) {
  const parts = [];
  for (let i = 0; i < numbers.length; i++) {
    const start = numbers[i];
    while (numbers[i + 1] === numbers[i] + 1) i++;
    parts.push(start === numbers[i] ? `${start}` : `${start}-${numbers[i]}`);
  }
  return parts.join(' ');
}

/** Every `node:coverage ignore`/`disable` directive, with the reason above it (or null). */
function exceptions(file) {
  const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
  const found = [];
  lines.forEach((line, index) => {
    if (!/node:coverage\s+(ignore|disable)/.test(line)) return;
    const reason = /\/\/\s*coverage:\s*(\S.*)$/.exec(lines[index - 1] ?? '');
    found.push({ line: index + 1, reason: reason ? reason[1].trim() : null });
  });
  return found;
}

function percent(hit, total) {
  return total === 0 ? '100.00' : ((100 * hit) / total).toFixed(2);
}

function check({ enforce }) {
  const records = readLcov();
  const problems = [];
  const listed = [];
  const totals = { lines: 0, hit: 0, branches: 0, branchesHit: 0, functions: 0, functionsHit: 0 };

  for (const file of gatedFiles()) {
    const record = records.get(join(ROOT, file));
    if (!record) {
      problems.push(`${file}: never loaded by any test`);
    } else {
      for (const key of Object.keys(totals)) totals[key] += record[key];
      if (record.uncovered.length > 0) problems.push(`${file}:${ranges(record.uncovered)}`);
    }
    for (const exception of exceptions(file)) {
      if (exception.reason) listed.push(`${file}:${exception.line}  ${exception.reason}`);
      else problems.push(`${file}:${exception.line}: coverage exception without a "// coverage: <reason>" line above it`);
    }
  }

  console.log('\nCoverage gate (100 % of lines in the server, the shared code and the CLI tools)');
  console.log(`  lines ${percent(totals.hit, totals.lines)} %   branches ${percent(totals.branchesHit, totals.branches)} %   ` +
              `functions ${percent(totals.functionsHit, totals.functions)} %   exceptions ${listed.length}`);
  if (listed.length > 0) {
    console.log('  Exceptions:');
    for (const entry of listed) console.log(`    ${entry}`);
  }
  if (problems.length === 0) {
    console.log('  ✔ passed');
    return 0;
  }
  console.log(enforce ? '  ✖ failed — not covered:' : '  Not covered by the tests that ran:');
  for (const problem of problems) console.log(`    ${problem}`);
  if (enforce) {
    console.log('  Add a test for each line. Only a crude failure case may become an exception;' +
                ' see AGENTS.md, "Keep statement coverage at 100 %".');
  }
  return enforce ? 1 : 0;
}

const selected = process.argv.slice(2);
const testFiles = selected.length > 0
  ? selected
  : TEST_DIRECTORIES.flatMap((directory) => readdirSync(join(ROOT, directory))
      .filter((name) => name.endsWith('.test.js')).sort().map((name) => join(directory, name)));

const status = runTests(testFiles);
if (status !== 0) process.exit(status);
process.exit(check({ enforce: selected.length === 0 }));
