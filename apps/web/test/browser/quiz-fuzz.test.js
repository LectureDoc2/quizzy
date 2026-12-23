/**
 * Hard quiz content on phones: every word and kind of markup from
 * quiz-cases.js, in every question type, played live and in practice mode,
 * plus a drawing far wider than a phone. QUIZ_INTENSIVE=1 (pnpm test:fuzz)
 * adds a generated quiz per phone and plays all cases on six sizes.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { intensive, seed } from '@quizzy/server/test/fuzz-settings.js';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createQuizServer } from '@quizzy/server/server.js';
import { buildPracticeCatalog } from '@quizzy/server/practice-catalog.js';
import { prepareQuiz } from '@quizzy/server/quiz-pipeline.js';
import { connectSocket, launchBrowser, openPage, PHONES, startStaticServer, tokenFor } from './harness.js';
import { loopbackHost, originFor } from '@quizzy/server/test/loopback.js';
import { phoneProblems } from './phone-layout.js';
import { generatedPhoneQuiz, phoneQuiz, svg } from '@quizzy/server/test/quiz-cases.js';

const SCREENSHOTS = new URL('../../test-results/quiz-fuzz/', import.meta.url);
const oversized = {
  title: 'Wide drawing', secret: 'quiz-fuzz-test',
  questions: [{ type: 'multiple-choice', text: svg(960), options: ['A', 'B'], correctIndices: [0] }]
};
const phones = intensive ? Object.keys(PHONES) : ['Android phone'];
// Replay the same quiz for a given viewport in both modes and engines.
const samples = intensive ? await fc.sample(generatedPhoneQuiz, { seed, numRuns: phones.length }) : [];

async function checkLayout(page, screen, quiz, errors) {
  assert.deepEqual(await phoneProblems(page, screen), []);
  assert.deepEqual(errors, []);
  // Long words wrap: only a drawing or a code block may scroll sideways. And
  // no slot scrolls vertically, which KaTeX's struts would otherwise cause.
  assert.deepEqual(await page.locator('[data-quiz-markup]').evaluateAll(slots => slots.flatMap(el => {
    const text = el.textContent.slice(0, 40);
    return [
      ...(el.scrollWidth > el.clientWidth + 1 && !el.querySelector('svg, pre') ? [`scrolls sideways: ${text}`] : []),
      ...(el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)
        ? [`scrolls vertically: ${text}`] : [])
    ];
  })), []);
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
  describe(`Hard quiz content in ${engine}`, () => {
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

    for (const [index, phone] of phones.entries()) {
      for (const mode of ['live', 'practice']) {
        play(phoneQuiz, phone, mode, 'variations');
        play(oversized, phone, mode, 'oversized');
        if (intensive) play(samples[index], phone, mode, `generated-${seed}`);
      }
    }
    // A wide drawing once widened Chromium's layout and hid Show final score from the tap.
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
          mkdirSync(SCREENSHOTS, { recursive: true });
          const file = fileURLToPath(new URL([name, engine, phone, mode, index].join('-').replaceAll(' ', '-') + '.png', SCREENSHOTS));
          t.diagnostic(`Question ${index}, screenshot ${file}`);
          await page.screenshot({ path: file, fullPage: true }).catch(e => t.diagnostic(e.message));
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
