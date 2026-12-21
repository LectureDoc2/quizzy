/**
 * The render worker's protocol: quiz JSON on stdin, one JSON reply on stdout.
 *
 * render-sandbox.test.js runs the worker under the sandbox's flags. Those deny
 * every file write, including the coverage data Node would record, so here the
 * worker runs as a plain child process. Its confinement is tested there.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareQuiz } from '../src/quiz-pipeline.js';

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '../src/render-worker.js');

/** Sends `input` to a fresh worker; resolves with its parsed reply and its stderr. */
function render(input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    // The worker stops reading a request that is too large.
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => {
      try {
        resolve({ reply: JSON.parse(stdout), stderr });
      } catch (err) {
        reject(new Error(`${err.message}\nstdout: ${stdout}\nstderr: ${stderr}`));
      }
    });
    child.stdin.end(input);
  });
}

const quiz = {
  title: 'Worker',
  questions: [
    { type: 'multiple-choice', text: 'Pick $x$', options: ['`a`', 'B'], correctIndices: [0], timeLimit: 20 },
    { type: 'estimation', text: 'How many?', correctAnswer: 42 }
  ]
};

describe('Render worker', () => {
  it('returns the rendered strings and the warnings of a valid quiz', async () => {
    const { reply } = await render(JSON.stringify(quiz));
    const expected = prepareQuiz(quiz);
    // Through JSON, as the reply travels: an estimation question has no options.
    assert.deepStrictEqual(reply, JSON.parse(JSON.stringify({
      ok: true,
      questions: expected.quiz.questions.map(({ text, options }) => ({ text, options })),
      warnings: expected.warnings
    })));
  });

  it('returns the errors of an invalid quiz', async () => {
    const { reply } = await render(JSON.stringify({ questions: 'none' }));
    assert.deepStrictEqual(reply, { ok: false, errors: prepareQuiz({ questions: 'none' }).errors });
  });

  it('rejects misplaced options before rendering (quiz fuzz seed 170)', async () => {
    const input = {
      questions: [
        { type: 'estimation', text: '', correctAnswer: 0, options: Number.MIN_VALUE },
        { type: 'short-answer', text: 'Name a letter', acceptedAnswers: ['A'], options: ['A', 'B'] }
      ]
    };
    const errors = [
      'question 1: options only apply to multiple-choice and ordering questions.',
      'question 2: options only apply to multiple-choice and ordering questions.'
    ];
    assert.deepStrictEqual(prepareQuiz(input), { valid: false, errors });
    const { reply, stderr } = await render(JSON.stringify(input));
    assert.deepStrictEqual(reply, { ok: false, errors });
    assert.strictEqual(stderr, '');
  });

  it('refuses a request larger than twice the server message limit', async () => {
    const { reply } = await render(Buffer.alloc(2 * 1024 * 1024 + 1, 0x20));
    assert.deepStrictEqual(reply, { ok: false, errors: ['The quiz is too large.'] });
  });

  it('answers a request that is not JSON with a sentence, and logs the details', async () => {
    const { reply, stderr } = await render('{ not json');
    assert.deepStrictEqual(reply, { ok: false, errors: ['The quiz could not be prepared for display.'] });
    assert.match(stderr, /render worker: SyntaxError/);
  });
});
