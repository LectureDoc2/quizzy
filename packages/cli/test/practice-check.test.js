/**
 * Which failures of the check may pass by themselves: the helper checks such a
 * version again (practice-repository.js). What the check finds is tested in
 * validate-practice.test.js.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from '../src/practice-check.js';

const QUIZ = { title: 'Legs', showCorrectAnswers: true, questions: [{ type: 'estimation', text: 'Legs of a spider?', correctAnswer: 8 }] };
const NOT_RENDERED = /could not be prepared/;

describe('check, while the renderer does not answer', () => {
  let dir;
  let before;
  const write = (name, content) => writeFileSync(join(dir, name), JSON.stringify(content));
  const list = (...ids) => write('practice.json', { quizzes: ids.map((id) => ({ id, file: `${id}.json` })) });
  /** Whether each error is the one expected, and nothing else. */
  const assertErrors = (errors, ...expected) => {
    assert.strictEqual(errors.length, expected.length, errors.join('\n'));
    expected.forEach((pattern, i) => assert.match(errors[i], pattern));
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'quizzy-check-'));
    before = process.env.RENDER_SOCKET;
    process.env.RENDER_SOCKET = join(dir, 'nobody-listens.sock');
    for (const id of ['a', 'b', 'c']) write(`${id}.json`, QUIZ);
    list('a', 'b', 'c');
  });
  afterEach(() => {
    if (before === undefined) delete process.env.RENDER_SOCKET;
    else process.env.RENDER_SOCKET = before;
    rmSync(dir, { recursive: true, force: true });
  });

  it('says that another try may help if that is all there is', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { errors, temporary } = await check(dir);
    assertErrors(errors, NOT_RENDERED, NOT_RENDERED, NOT_RENDERED);
    assert.strictEqual(temporary, true);
  });

  it('does not if a file has to be corrected as well', async (t) => {
    t.mock.method(console, 'warn', () => {});
    write('b.json', { ...QUIZ, secret: 'unused' });
    let { errors, temporary } = await check(dir);
    assertErrors(errors, NOT_RENDERED, NOT_RENDERED, NOT_RENDERED, /^b\.json: Remove "secret"/);
    assert.strictEqual(temporary, false);

    write('b.json', QUIZ);
    list('a', 'b');
    ({ errors, temporary } = await check(dir));
    assertErrors(errors, NOT_RENDERED, NOT_RENDERED, /^c\.json: no catalog lists this file/);
    assert.strictEqual(temporary, false);
  });

  it('does not take a file for unlisted that it had no time to come to', async (t) => {
    t.mock.method(console, 'warn', () => {});
    // A minute for each quiz, of the two that a catalog may take.
    let now = 0;
    t.mock.method(performance, 'now', () => (now += 61_000));
    let { errors, temporary } = await check(dir);
    assertErrors(errors, NOT_RENDERED, NOT_RENDERED, /took too long/);
    assert.strictEqual(temporary, true);

    write('a.json', { ...QUIZ, secret: 'unused' });
    ({ errors, temporary } = await check(dir));
    assertErrors(errors, NOT_RENDERED, NOT_RENDERED, /took too long/, /^a\.json: Remove "secret"/);
    assert.strictEqual(temporary, false);
  });
});
