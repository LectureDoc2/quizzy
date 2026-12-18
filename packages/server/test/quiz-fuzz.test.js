import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import fc from 'fast-check';
import { evidence, generated, invalid, mutated, runs, seed } from './quiz-cases.js';

let worker;
after(() => worker?.terminate());

async function render(quiz) {
  worker ??= new Worker(new URL('./quiz-fuzz-worker.js', import.meta.url));
  try {
    const reply = once(worker, 'message', { signal: AbortSignal.timeout(10000) });
    worker.postMessage(quiz);
    return (await reply)[0];
  } catch (error) {
    await worker.terminate();
    worker = undefined;
    throw error;
  }
}

function check(quiz, result, expected) {
  if (expected !== undefined) assert.equal(result.valid, expected, result.errors?.join('\n'));
  if (!result.valid) {
    assert.ok(result.errors.length > 0 && result.errors.every(e => typeof e === 'string' && e.trim()));
    return;
  }
  assert.equal(result.valid, true);
  assert.equal(result.quiz.questions.length, quiz.questions.length);
  for (const [i, original] of quiz.questions.entries()) {
    const { text, options, ...answers } = result.quiz.questions[i];
    const { text: input, options: choices, ...before } = original;
    assert.deepEqual(answers, before);
    assert.equal(typeof text, 'string');
    if (input === '$x^2$') assert.match(text, /class="katex"/);
    if (input === '\n```\n$PATH\n```\n') assert.match(text, /<code[^>]*>\$PATH/);
    if (choices) {
      assert.equal(options.length, choices.length);
      for (const [j, option] of options.entries()) {
        assert.equal(typeof option, 'string');
        // Generated choices carry their original index through formatting.
        if (choices[j].startsWith(String(j))) assert.ok(option.startsWith(String(j)));
      }
    }
  }
}

for (const [name, cases, expected] of [
  ['generated', generated, true],
  ['demo', mutated, true],
  ['invalid', invalid, false],
  ['unknown', fc.jsonValue(), undefined]
]) {
  it(`${name} quizzes, seed ${seed}, ${runs} cases`, async t => {
    const result = await fc.check(fc.asyncProperty(cases, async quiz => {
      check(quiz, await render(quiz), expected);
    }), { seed, numRuns: runs });
    if (result.failed) {
      const file = evidence(name + '-' + seed, result.counterexample[0]);
      t.diagnostic(`${file}.json, path ${result.counterexamplePath}. Replay: FUZZ_SEED=${seed} FUZZ_RUNS=${runs} pnpm test:fuzz`);
      throw result.errorInstance;
    }
  });
}
