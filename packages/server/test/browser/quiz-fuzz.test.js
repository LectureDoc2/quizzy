import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createQuizServer } from '../../src/server.js';
import { buildPracticeCatalog } from '../../src/practice-catalog.js';
import { prepareQuiz } from '../../src/quiz-pipeline.js';
import { connectSocket, launchBrowser, openPage, PHONES, startStaticServer, tokenFor } from './harness.js';
import { loopbackHost, originFor } from '../loopback.js';
import { phoneProblems } from './phone-layout.js';
import { evidence, intensive, phoneQuiz, seed, svg } from '../quiz-cases.js';

const [sample] = fc.sample(phoneQuiz, { seed, numRuns: 1 });
// Reduced from seed 1093578575. Run independently so a failure here cannot
// prevent the remaining types or the wide SVG case from being played.
const regression = {
  title: 'Long answer', secret: 'quiz-fuzz-test',
  questions: [{ type: 'multiple-choice', text: 'Pick', options: ['x'.repeat(96), 'Other'], correctIndices: [0] }]
};
const oversized = {
  title: 'Wide drawing', secret: 'quiz-fuzz-test',
  questions: [{ type: 'multiple-choice', text: svg(960), options: ['A', 'B'], correctIndices: [0] }]
};
const phones = intensive ? Object.keys(PHONES) : ['Android phone'];

async function checkLayout(page, screen, quiz, errors) {
  assert.deepEqual(await phoneProblems(page, screen), []);
  assert.deepEqual(errors, []);
  if (quiz === regression) {
    // Wrapping must not turn a long word into a sideways scrolling answer.
    const option = page.locator('.option [data-quiz-markup], .option[data-quiz-markup]').first();
    assert.ok(await option.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  if (quiz === oversized) {
    const drawing = page.locator('.question__text');
    assert.ok(await drawing.evaluate(el => {
      const svg = el.querySelector('svg');
      el.scrollLeft = el.scrollWidth;
      const reachable = el.scrollLeft > 0 && svg.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1;
      el.scrollLeft = 0;
      return reachable;
    }), 'the right edge of the wide drawing must be reachable inside the question');
  }
}

async function answer(page, question) {
  switch (question.type) {
    case 'multiple-choice': await page.locator('.option').first().click(); break;
    case 'ordering': await page.locator('.ordering__move:enabled').first().click(); break;
    case 'short-answer': await page.fill('#answer', question.acceptedAnswers[0]); break;
    case 'estimation': await page.fill('#answer', String(question.correctAnswer)); break;
  }
  await page.click('#submit-btn');
  await page.waitForSelector('.feedback');
}

for (const engine of ['chromium', 'webkit']) {
  describe(`Generated quiz in ${engine}, seed ${seed}`, () => {
    let server, port, statics, browser;
    before(async () => {
      server = createQuizServer({ heartbeatIntervalMs: 60000 });
      port = await server.listen(0, loopbackHost());
      statics = await startStaticServer(port);
      browser = await launchBrowser(engine);
    });
    after(async () => {
      await browser?.close();
      await statics?.close();
      await server?.close();
    });

    for (const phone of phones) {
      for (const mode of ['live', 'practice']) {
        play(sample, phone, mode, 'sample');
        play(oversized, phone, mode, 'oversized');
        play(regression, phone, mode, 'long-answer');
      }
    }
    // Keep the landscape tap failure from the intensive run reproducible.
    if (!intensive && engine === 'chromium') play(oversized, 'phone in landscape', 'practice', 'oversized');

    function play(quiz, phone, mode, name) {
      it(`${name}, ${phone}, ${mode}`, async t => {
        const page = await openPage(browser, PHONES[phone]);
        page.setDefaultTimeout(8000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const presenter = mode === 'live' && connectSocket(originFor('ws', loopbackHost(), port) + '/ws');
        let roomId, index = 0;
        try {
          if (presenter) {
            await presenter.opened;
            presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(phone, quiz), quiz });
            ({ roomId } = await presenter.take('room_created', 15000));
            await page.goto(statics.origin + '/join.html?room=' + roomId);
            await page.fill('#name', 'Alice Adams');
            await page.click('#join-btn');
            await page.waitForSelector('.waiting');
            presenter.sendJson({ type: 'start_game' });
          } else {
            const { catalog } = await buildPracticeCatalog(
              { resultsSeconds: 60, quizzes: [{ id: 'sample', file: 'sample' }] }, () => quiz, { prepareQuiz }
            );
            server.setPracticeCatalog(catalog);
            await page.goto(statics.origin + '/join.html?practice=sample');
          }
          for (const question of quiz.questions) {
            index++;
            await page.waitForFunction(label =>
              document.querySelector('#question-progress')?.textContent === label &&
              document.querySelector('#submit-btn'), `Question ${index} of ${quiz.questions.length}`);
            await checkLayout(page, 'question', quiz, errors);
            await answer(page, question);
            await checkLayout(page, 'feedback', quiz, errors);
            if (presenter) presenter.sendJson({ type: 'next_question' });
            else {
              const next = page.locator('#practice-next-btn');
              await next.evaluate(button => button.scrollIntoView({ block: 'center' }));
              await next.tap();
            }
          }
          await page.waitForSelector('.results h2');
          assert.deepEqual(errors, []);
        } catch (error) {
          const base = evidence([name, engine, phone, mode, seed, index].join('-').replaceAll(' ', '-'), quiz);
          t.diagnostic(`Question ${index}, ${base}.json. Replay with FUZZ_SEED=${seed} pnpm test:fuzz`);
          await page.screenshot({ path: base + '.png', fullPage: true }).catch(e => t.diagnostic(e.message));
          throw error;
        } finally {
          if (presenter) presenter.terminate();
          await page.close();
          if (roomId) server.roomManager.removeRoom(roomId);
        }
      });
    }
  });
}
