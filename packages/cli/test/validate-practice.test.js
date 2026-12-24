/**
 * `pnpm validate-practice`, run as a contributor or a GitHub workflow runs it.
 * What makes a file or a catalog acceptable is tested with the modules that
 * decide it (practice-files.js, practice-catalog.js).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), '../src/validate-practice.js');

function run(args, env = {}) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GITHUB_')));
  const { status, stdout, stderr } = spawnSync(process.execPath, [TOOL, ...args], {
    env: { ...inherited, ...env }, encoding: 'utf8'
  });
  return { status, stdout, stderr };
}

/** An entry, and a quiz, with nothing left to say. */
const ENTRY = {
  id: 'legs', file: 'legs.json', category: 'Animals', description: 'Counting.', lecturer: 'Dr. Jane Doe',
  lecture: 'Zoology 1', unit: 'Legs', keywords: ['Spiders'], language: 'en'
};
const QUIZ = { title: 'Legs', showCorrectAnswers: true, questions: [{ type: 'estimation', text: 'Legs of a spider?', correctAnswer: 8 }] };

describe('validate-practice', () => {
  let root;
  let dir;
  const write = (name, content) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'quizzy-practice-cli-'));
    dir = join(root, 'repository');
    write('practice.json', { include: ['animals/catalog.json'] });
    write('animals/catalog.json', { quizzes: [ENTRY] });
    write('animals/legs.json', QUIZ);
    write('README.md', 'Not a quiz.');
    write('.github/settings.json', 'not looked at');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('explains its usage', () => {
    for (const args of [[], ['--help'], [dir, dir]]) {
      const { status, stderr } = run(args);
      assert.strictEqual(status, 2);
      assert.match(stderr, /^Usage: pnpm validate-practice <directory>/);
    }
  });

  it('rejects executable files and presenter secrets without printing their values', () => {
    write('animals/legs.json', { ...QUIZ, secret: 'private-value' });
    const result = run([dir]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Remove "secret"/);
    assert.doesNotMatch(result.stderr, /private-value/);
    chmodSync(join(dir, 'animals/legs.json'), 0o755);
    assert.match(run([dir]).stderr, /marked as executable/);
  });

  it('accepts a collection a server can use', () => {
    assert.deepStrictEqual(run([dir]), { status: 0, stdout: '✓ 1 practice quiz can be used\n', stderr: '' });
  });

  it('reports what the server would skip, and files no catalog lists', () => {
    write('practice.json', { quizzes: [{ id: 'gone', file: 'gone.json' }], include: ['animals/catalog.json'] });
    write('animals/forgotten.json', QUIZ);
    write('plants/catalog.json', { quizzes: [] });
    const { status, stdout, stderr } = run([dir]);
    assert.strictEqual(status, 1);
    assert.strictEqual(stdout, '');
    assert.match(stderr, /^✗ entry 1 \("gone"\): cannot read gone\.json: /m);
    assert.match(stderr, /^✗ animals\/forgotten\.json: no catalog lists this file/m);
    assert.match(stderr, /^✗ plants\/catalog\.json: not in use\. Add it to "include" in practice\.json\.$/m);
    assert.match(stderr, /^✗ 3 problems to fix$/m);
  });

  it('reports a file the server would refuse, and only that', () => {
    symlinkSync('legs.json', join(dir, 'animals/link.json'));
    const { status, stderr } = run([dir]);
    assert.strictEqual(status, 1);
    assert.match(stderr, /^✗ "animals\/link\.json": is a symbolic link; .*\n✗ 1 problem to fix\n$/);
  });

  it('needs a main catalog, and a directory', () => {
    rmSync(join(dir, 'practice.json'));
    assert.match(run([dir]).stderr, /^✗ there is no practice\.json in /);
    const { status, stderr } = run([join(dir, 'nowhere')]);
    assert.strictEqual(status, 1);
    assert.match(stderr, /^✗ cannot be checked: ENOENT/);
  });

  it('refuses information that has no effect, in a catalog and in a quiz', () => {
    write('practice.json', { include: ['animals/catalog.json'], title: 'Quizzes' });
    write('animals/catalog.json', `{ "defaults": { "keywords": ["x"] }, "quizzes": [
      ${JSON.stringify({ ...ENTRY, tags: ['y'] }).replace('"unit"', '"unit":"Arms",\n"unit"')} ] }`);
    write('animals/legs.json', JSON.stringify({ ...QUIZ, showCorectAnswers: true, leaderbord: 'x' }, null, 1)
      .replace('"text"', '"text": "Arms?",\n"timelimit": 5,\n"text"'));
    const { status, stderr } = run([dir]);
    assert.strictEqual(status, 1);
    for (const message of [
      /^✗ unknown property "title"\.$/m,
      /^✗ animals\/catalog\.json: defaults: unknown property "keywords"\.$/m,
      /^✗ animals\/catalog\.json, entry 1 \("legs"\): unknown property "tags"; did you mean "keywords"\?$/m,
      /^✗ animals\/catalog\.json, line 3: "unit" is given again, after line 2; only the last value counts\.$/m,
      /^✗ animals\/legs\.json, line \d+: "text" is given again/m,
      /^✗ animals\/legs\.json, line \d+: showCorectAnswers is not a property of a quiz/m,
      /^✗ animals\/legs\.json, line \d+: question 1: timelimit is not a property/m,
      /^✗ 8 problems to fix$/m
    ]) assert.match(stderr, message);
    assert.doesNotMatch(stderr, /^!/m, 'none of them twice');
  });

  it('points out information that is missing, until told that there is none', () => {
    write('animals/catalog.json', { defaults: { category: 'Animals', language: 'en' }, quizzes: [{ id: 'legs', file: 'legs.json' }] });
    write('animals/legs.json', { questions: QUIZ.questions });
    const { status, stdout, stderr } = run([dir]);
    assert.strictEqual(status, 0);
    assert.strictEqual(stdout, '✓ 1 practice quiz can be used, 3 things worth a look\n');
    assert.match(stderr, /^! animals\/catalog\.json, entry 1 \("legs"\): no description, no lecturer, no lecture, no keywords\. .*"lecture": null/m);
    assert.match(stderr, /^! animals\/legs\.json: no title, /m);
    assert.match(stderr, /^! animals\/legs\.json: showCorrectAnswers is not set, /m);

    write('animals/catalog.json', { quizzes: [{ ...ENTRY, unit: undefined }] });
    write('animals/legs.json', QUIZ);
    assert.match(run([dir]).stderr, /^! animals\/catalog\.json, entry 1 \("legs"\): no unit\. /);

    write('animals/catalog.json', { quizzes: [{ id: 'legs', file: 'legs.json', category: null, description: null, lecturer: null, lecture: null, keywords: null, language: null }] });
    write('animals/legs.json', { ...QUIZ, showCorrectAnswers: false });
    assert.deepStrictEqual(run([dir]), { status: 0, stdout: '✓ 1 practice quiz can be used\n', stderr: '' });
  });

  it('passes on the advice on how a quiz is written', () => {
    write('animals/legs.json', { ...QUIZ, questions: Array(5).fill({
      type: 'multiple-choice', text: 'Which one?', options: ['a', 'b'], correctIndices: [0], randomOrder: true
    }) });
    const { status, stderr } = run([dir]);
    assert.strictEqual(status, 0);
    assert.match(stderr, /^! animals\/legs\.json: All 5 questions are multiple-choice questions/m);
  });

  it('has nothing to add where a file cannot be read or used at all', () => {
    write('practice.json', { quizzes: [null], include: ['animals/catalog.json', 'plants/catalog.json', 'rocks/catalog.json', 7] });
    write('plants/catalog.json', '{ "quizzes": [');
    write('rocks/catalog.json', 'null');
    write('animals/legs.json', { title: 'Legs' });
    const { status, stderr } = run([dir]);
    assert.strictEqual(status, 1);
    assert.match(stderr, /^✗ 5 problems to fix$/m);
    assert.doesNotMatch(stderr, /^!/m);
  });

  it('attaches each finding to its place in a pull request, those of changed files first', () => {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
    write('practice.json', { resultsSeconds: 0, quizzes: [{ id: 'gone', file: 'gone.json' }], include: ['animals/catalog.json'] });
    write('animals/legs.json', { title: '100 %', questions: QUIZ.questions });
    git('init', '--quiet');
    git('add', '.');
    git('commit', '--quiet', '--message', 'before');
    write('animals/catalog.json', `{ "quizzes": [\n${JSON.stringify({ ...ENTRY, tags: ['y'], unit: undefined })} ] }`);
    git('commit', '--quiet', '--all', '--message', 'after');
    const github = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request' };
    const files = (env) => run([dir], env).stderr.split('\n').filter((line) => line.startsWith('::'));

    const lines = files(github);
    assert.deepStrictEqual(lines.map((line) => line.split('::')[1]), [
      'error file=animals/catalog.json,line=2', 'error file=practice.json', 'error file=practice.json,line=1',
      'warning file=animals/catalog.json,line=2', 'warning file=animals/legs.json'
    ]);
    assert.match(files({ GITHUB_ACTIONS: 'true' })[0], /^::error file=practice\.json::/);
    write('animals/legs.json', { ...QUIZ, title: 'x', questions: [{ ...QUIZ.questions[0], '50%': 1 }] });
    assert.ok(files(github).some((line) => /^::error file=animals\/legs\.json,line=1::.*50%25 is not a property.*%0A/.test(line)));
  });

  it('writes the result to the page of a GitHub workflow run, as text', () => {
    const summary = join(root, 'summary.md');
    write('animals/catalog.json', { quizzes: [ENTRY, { id: '<img src=x>', file: 'legs.json' }] });
    write('animals/legs.json', {
      ...QUIZ, questions: [{ ...QUIZ.questions[0], text: '```cobol\nDISPLAY "HI".\n```' }]
    });
    assert.strictEqual(run([dir], { GITHUB_STEP_SUMMARY: summary }).status, 1);
    const page = readFileSync(summary, 'utf8');
    assert.match(page, /^## ✗ 1 problem to fix\n\n<pre>.*&lt;img src=x&gt;.*<\/pre>\n\n### Worth a look\n\n<pre>.*cobol/s);
    assert.ok(!page.includes('<img'));

    write('animals/catalog.json', { quizzes: [ENTRY] });
    write('animals/legs.json', QUIZ);
    rmSync(summary);
    assert.strictEqual(run([dir], { GITHUB_STEP_SUMMARY: summary }).status, 0);
    assert.strictEqual(readFileSync(summary, 'utf8'), '## ✓ 1 practice quiz can be used\n');
  });
});
