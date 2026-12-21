/**
 * The command-line tools for quiz authors, run the way an author runs them:
 * `node tools/validate-quiz.js` and `node tools/encrypt-quiz.js`.
 *
 * What they check and how they encrypt is tested with the modules they share
 * with the server and the documentation page; this is about the command line:
 * arguments, exit codes, and what ends up on the terminal and on disk.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptAESGCMPBKDF } from '@lecturedoc2/libcrypto';

const TOOLS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tools');

/** Runs a tool; `env` replaces QUIZ_PASSWORD and friends, nothing else of ours leaks in. */
function run(tool, args, env = {}) {
  const { QUIZ_PASSWORD, ...inherited } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(TOOLS, tool), ...args], {
    env: { ...inherited, ...env },
    encoding: 'utf8'
  });
  return { status, stdout, stderr };
}

const SECRET = 'q7Vx2LmT9pRk4ZsW8nYb3HcJ6dFg1AeU';
const question = (text) => ({ type: 'estimation', text, correctAnswer: 8 });

let dir;
const file = (name, content) => {
  const path = join(dir, name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return path;
};

before(() => { dir = mkdtempSync(join(tmpdir(), 'quizzy-cli-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

describe('validate-quiz', () => {
  it('explains its usage when no file is given', () => {
    const { status, stderr } = run('validate-quiz.js', ['--strict']);
    assert.strictEqual(status, 2);
    assert.match(stderr, /^Usage: node tools\/validate-quiz\.js/);
  });

  it('accepts a quiz without warnings and summarizes it', () => {
    const one = file('one.json', { secret: SECRET, questions: [question('How many legs does a spider have?')] });
    const two = file('two.json', {
      secret: SECRET,
      title: 'Animals',
      questions: [question('How many legs does a spider have?'), question('How many legs does an ant have?')]
    });
    const { status, stdout, stderr } = run('validate-quiz.js', [one, two, '--strict']);
    assert.strictEqual(status, 0, stderr);
    assert.strictEqual(stdout, `✓ ${one}  (1 question)\n✓ ${two}  (2 questions — Animals)\n`);
  });

  it('reports warnings, and fails on them only with --strict', () => {
    const unsecured = file('unsecured.json', { questions: [question('How many legs does a spider have?')] });
    const relaxed = run('validate-quiz.js', [unsecured]);
    assert.strictEqual(relaxed.status, 0);
    assert.match(relaxed.stderr, new RegExp(`^! ${unsecured.replace(/[.\\]/g, '\\$&')}  \\(1 question\\)\n    No "secret" field\\.`));

    const strict = run('validate-quiz.js', [unsecured, '--strict']);
    assert.strictEqual(strict.status, 1);
    assert.match(strict.stderr, /\n\d+ warning\(s\), and --strict was given\.\n$/);
  });

  it('rejects unreadable files, malformed JSON and invalid quizzes, and checks the rest', () => {
    const missing = join(dir, 'missing.json');
    const malformed = file('malformed.json', '{ "questions": [ }');
    const invalid = file('invalid.json', { secret: SECRET, questions: 'none' });
    const valid = file('valid.json', { secret: SECRET, questions: [question('How many legs does a spider have?')] });
    const { status, stdout, stderr } = run('validate-quiz.js', [missing, malformed, invalid, valid]);
    assert.strictEqual(status, 1);
    assert.match(stderr, new RegExp(`✗ ${missing}\n    cannot be read: ENOENT`));
    assert.match(stderr, new RegExp(`✗ ${malformed}\n    invalid JSON at line 1, column 18`));
    assert.match(stderr, new RegExp(`✗ ${invalid}\n    `));
    assert.match(stderr, /\n3 of 4 file\(s\) cannot be used\.\n$/);
    assert.strictEqual(stdout, `✓ ${valid}  (1 question)\n`);
  });
});

describe('encrypt-quiz', () => {
  const quiz = { secret: SECRET, questions: [question('How many legs does a spider have?')] };

  it('explains its usage when an argument or the password is missing', () => {
    for (const args of [[], ['in.json'], ['in.json', 'out.txt']]) {
      const { status, stderr } = run('encrypt-quiz.js', args);
      assert.strictEqual(status, 2, args.join(' '));
      assert.match(stderr, /^Usage: node tools\/encrypt-quiz\.js/);
    }
  });

  it('encrypts with the password from the command line or from QUIZ_PASSWORD', async () => {
    const input = file('plain.json', quiz);
    for (const [args, env, password] of [
      [['argument.txt', 'from the argument'], {}, 'from the argument'],
      [['variable.txt'], { QUIZ_PASSWORD: 'from the variable' }, 'from the variable']
    ]) {
      const output = join(dir, args[0]);
      const { status, stdout, stderr } = run('encrypt-quiz.js', [input, output, ...args.slice(1)], env);
      assert.strictEqual(status, 0, stderr);
      assert.strictEqual(stdout, `Encrypted quiz written to ${output}\n`);
      const decrypted = await decryptAESGCMPBKDF(readFileSync(output, 'utf8'), password);
      assert.deepStrictEqual(JSON.parse(decrypted), quiz);
    }
  });

  it('refuses to encrypt malformed JSON, and writes nothing', () => {
    const input = file('broken.json', '{ "questions": [ }');
    const output = join(dir, 'broken.txt');
    const { status, stderr } = run('encrypt-quiz.js', [input, output, 'secret password']);
    assert.strictEqual(status, 1);
    assert.match(stderr, new RegExp(`^✗ ${input} was not encrypted:\n    `));
    assert.strictEqual(existsSync(output), false);
  });
});
