/**
 * `pnpm validate-practice`, run as a contributor or a GitHub workflow runs it.
 * What makes a file or a catalog acceptable is tested with the modules that
 * decide it (practice-files.js, practice-catalog.js).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), '../src/validate-practice.js');

function run(args, env = {}) {
  const { GITHUB_STEP_SUMMARY, ...inherited } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [TOOL, ...args], {
    env: { ...inherited, ...env }, encoding: 'utf8'
  });
  return { status, stdout, stderr };
}

const QUIZ = { title: 'Legs', questions: [{ type: 'estimation', text: 'Legs of a spider?', correctAnswer: 8 }] };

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
    write('animals/catalog.json', { quizzes: [{ id: 'legs', file: 'legs.json' }] });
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

  it('writes the result to the page of a GitHub workflow run, as text', () => {
    const summary = join(root, 'summary.md');
    write('animals/catalog.json', { quizzes: [{ id: 'legs', file: 'legs.json' }, { id: '<img src=x>', file: 'legs.json' }] });
    write('animals/legs.json', {
      ...QUIZ, questions: [{ ...QUIZ.questions[0], text: '```cobol\nDISPLAY "HI".\n```' }]
    });
    assert.strictEqual(run([dir], { GITHUB_STEP_SUMMARY: summary }).status, 1);
    const page = readFileSync(summary, 'utf8');
    assert.match(page, /^## ✗ 1 problem to fix\n\n<pre>.*&lt;img src=x&gt;.*<\/pre>\n\n### Worth a look\n\n<pre>.*cobol/s);
    assert.ok(!page.includes('<img'));

    write('animals/catalog.json', { quizzes: [{ id: 'legs', file: 'legs.json' }] });
    write('animals/legs.json', QUIZ);
    rmSync(summary);
    assert.strictEqual(run([dir], { GITHUB_STEP_SUMMARY: summary }).status, 0);
    assert.strictEqual(readFileSync(summary, 'utf8'), '## ✓ 1 practice quiz can be used\n');
  });
});
