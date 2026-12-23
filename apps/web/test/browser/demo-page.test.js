/**
 * The demo page in a browser: every demo loads into its <ld-quiz>, the
 * encrypted ones open with the password the page gives, and every question
 * of every demo fits a phone.
 *
 * test/demo-page.test.js checks the page's rules without a browser.
 *
 * The component's sources import packages by their bare names, which a
 * browser cannot resolve and the harness does not serve, so the test bundles
 * the component with esbuild, as build.js does, and answers the page's
 * request for /component/ld-quiz.js with that bundle.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { createQuizServer } from '@quizzy/server/server.js';
import {
  gallerySuffix, startStaticServer, launchBrowser, openPage, tokenFor, connectSocket, PHONES,
  LD_QUIZ_ROOT, DEMO_QUIZZES_ROOT
} from './harness.js';
import { loopbackHost, originFor } from '@quizzy/server/test/loopback.js';

/** Screenshots of every screen, for a look; test-results/ is not checked in. */
const SCREENSHOTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-results', 'demo-quizzes' + gallerySuffix);

/** The password demo.html gives for its encrypted demos. */
const PASSWORD = 'test123';

const demoFiles = readdirSync(DEMO_QUIZZES_ROOT).filter((name) => name.endsWith('.json')).sort();
const demoQuiz = (name) => JSON.parse(readFileSync(join(DEMO_QUIZZES_ROOT, name), 'utf8'));

describe('The demo page (browser, full stack)', () => {
  let quizServer;
  let backendPort;
  let statics;
  let browser;
  let component;
  const sockets = [];

  before(async () => {
    quizServer = createQuizServer({ heartbeatIntervalMs: 60_000 });
    backendPort = await quizServer.listen(0, loopbackHost());
    statics = await startStaticServer(backendPort);
    const bundle = await esbuild.build({
      entryPoints: [join(LD_QUIZ_ROOT, 'ld-quiz.js')],
      bundle: true,
      format: 'esm',
      write: false,
      logLevel: 'silent'
    });
    component = bundle.outputFiles[0].text;
    browser = await launchBrowser();
    rmSync(SCREENSHOTS, { recursive: true, force: true });
  });

  after(async () => {
    for (const ws of sockets) {
      try { ws.terminate(); } catch { /* already gone */ }
    }
    await browser?.close();
    await statics?.close();
    await quizServer?.close();
  });

  async function openDemoPage() {
    const page = await openPage(browser, { viewport: { width: 1280, height: 900 } });
    await page.route('**/component/ld-quiz.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: component }));
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`${statics.origin}/demo.html`);
    return { page, errors };
  }

  it('loads every demo into its <ld-quiz>, the encrypted ones behind a password', async () => {
    const { page, errors } = await openDemoPage();
    try {
      const slots = await page.$$eval('.demo-quiz', (nodes) =>
        nodes.map((node) => ({ id: node.closest('section').id, file: node.dataset.quiz, encrypted: 'encrypted' in node.dataset })));
      assert.strictEqual(slots.length, 7);
      await page.waitForFunction((count) => {
        const quizzes = [...document.querySelectorAll('.demo-quiz > ld-quiz')];
        return quizzes.length === count &&
          quizzes.every((quiz) => quiz.shadowRoot?.querySelector('.quiz-title, #password'));
      }, slots.length);

      const shown = await page.$$eval('.demo-quiz > ld-quiz', (quizzes) => quizzes.map((quiz) => ({
        title: quiz.shadowRoot.querySelector('.quiz-preview .quiz-title')?.textContent ?? null,
        password: Boolean(quiz.shadowRoot.querySelector('#password')),
        name: quiz.shadowRoot.querySelector('#presenter-name').value
      })));
      slots.forEach((slot, i) => {
        assert.strictEqual(shown[i].password, slot.encrypted, slot.id);
        // Nobody's name is filled in: two visitors under one name share a room.
        assert.strictEqual(shown[i].name, '', `${slot.id}: a presenter name is filled in`);
        if (!slot.encrypted) {
          const file = slot.file.replace('/demo-quizzes/', '');
          assert.strictEqual(shown[i].title, demoQuiz(file).title, slot.id);
        }
      });
      assert.deepStrictEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('opens each encrypted demo with the password the page gives', async () => {
    const { page, errors } = await openDemoPage();
    try {
      for (const id of ['bonus', 'exam', 'student-exam']) {
        const quiz = page.locator(`#${id} ld-quiz`);
        await quiz.locator('#password').waitFor();
        await quiz.locator('#presenter-name').fill(`Demo test ${id}`);
        await quiz.locator('#password').fill(PASSWORD);
        // Starting opens the control window.
        const [control] = await Promise.all([
          page.waitForEvent('popup'),
          quiz.locator('button[type="submit"]').click()
        ]);
        await control.waitForLoadState();
        assert.match(control.url(), /\/control\.html\?/);
        await control.close();
        await quiz.locator('.quiz-lobby').waitFor();
      }
      const rooms = [...quizServer.roomManager.rooms.values()].map((room) => room.quiz.title);
      for (const file of ['internet-bonus-quiz.en.json', 'algorithms-exam-quiz.en.json', 'databases-exam-quiz.en.json']) {
        assert.ok(rooms.includes(demoQuiz(file).title), `${file}: no room was opened`);
      }
      assert.deepStrictEqual(errors, []);
    } finally {
      await page.close();
      for (const id of [...quizServer.roomManager.rooms.keys()]) quizServer.roomManager.removeRoom(id);
    }
  });

  it('shows the quiz title in the lobby as text, never as markup', async () => {
    const { page, errors } = await openDemoPage();
    try {
      const title = '<img src=x class="injected">Markup <b>title</b>';
      await page.locator('ld-quiz').first().waitFor();
      // A quiz of its own, set up like the demos (same server, same component).
      await page.evaluate((title) => {
        const model = document.querySelector('ld-quiz');
        const quiz = document.createElement('ld-quiz');
        for (const { name, value } of model.attributes) {
          if (name !== 'quiz' && name !== 'encrypted') quiz.setAttribute(name, value);
        }
        quiz.id = 'title-test';
        quiz.setAttribute('quiz', JSON.stringify({
          title,
          questions: [{ type: 'multiple-choice', text: 'Pick one', options: ['A', 'B'], correctIndices: [0] }]
        }));
        document.body.append(quiz);
      }, title);
      const quiz = page.locator('#title-test');
      await quiz.locator('#presenter-name').fill('Title test');
      const [control] = await Promise.all([
        page.waitForEvent('popup'),
        quiz.locator('#btn-start').click()
      ]);
      await control.close();
      await quiz.locator('.quiz-lobby').waitFor();

      const heading = quiz.locator('.quiz-lobby .quiz-title');
      assert.strictEqual(await heading.textContent(), title);
      assert.strictEqual(await quiz.locator('.quiz-lobby .injected').count(), 0);
      assert.deepStrictEqual(errors, []);
    } finally {
      await page.close();
      for (const id of [...quizServer.roomManager.rooms.keys()]) quizServer.roomManager.removeRoom(id);
    }
  });

  /**
   * What does not fit the screen: the page, a drawing, or a line of code. A
   * code block that is too wide scrolls on its own, which the phone layout
   * rules allow; a demo should not need it, since a student easily misses
   * the hidden end of a line.
   */
  const overflow = (page) => page.evaluate(() => {
    const width = window.innerWidth;
    const found = [];
    if (document.documentElement.scrollWidth > width + 1) {
      found.push(`the page is ${document.documentElement.scrollWidth} px wide`);
    }
    for (const svg of document.querySelectorAll('svg')) {
      const { left, right } = svg.getBoundingClientRect();
      if (right > width + 1 || left < -1) found.push(`an SVG spans ${Math.round(left)}..${Math.round(right)} px`);
    }
    // highlight.js lets the <code> inside the <pre> scroll.
    for (const block of document.querySelectorAll('pre, pre > code')) {
      if (block.scrollWidth > block.clientWidth + 1) {
        const line = block.textContent.split('\n').reduce((a, b) => (b.length > a.length ? b : a));
        found.push(`a code block needs scrolling: "${line.trim()}"`);
      }
    }
    return found;
  });

  const phone = 'Android phone';

  /** A student-driven exam: the questions come in the student's own order, and the results at the end. */
  async function takeExam(page, quiz, look) {
    const total = quiz.questions.length;
    for (let number = 1; number <= total; number++) {
      await page.waitForFunction(
        (text) => document.getElementById('exam-position')?.textContent === text, `Question ${number} of ${total}`
      );
      const typed = await page.locator('#answer').count() > 0;
      const type = await page.locator('#ordering').count() > 0 ? 'ordering' : typed ? 'typed' : 'multiple-choice';
      await look(`${String(number).padStart(2, '0')}-${type}`);
      if (typed) await page.fill('#answer', '1200');
      await page.click(number < total ? '#exam-next' : '#exam-end');
      if (!typed || number === total) await page.click('#confirm-dialog-confirm');
    }
    await page.waitForSelector('.exam-review');
    await look('results');
  }

  for (const file of demoFiles) {
    it(`${file}: every question and its results fit a ${PHONES[phone].viewport.width} px phone`, async () => {
      const quiz = demoQuiz(file);
      const presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
      sockets.push(presenter);
      await presenter.opened;
      presenter.sendJson({ type: 'create_room', presenterToken: tokenFor('Demo test', quiz), quiz });
      const created = await presenter.take('room_created', 15_000);
      assert.deepStrictEqual(created.warnings ?? [], [], `${file}: the server warns`);

      const page = await openPage(browser, PHONES[phone]);
      const shots = join(SCREENSHOTS, file.replace(/\.json$/, ''));
      mkdirSync(shots, { recursive: true });
      const look = async (name) => {
        await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
        assert.deepStrictEqual(await overflow(page), [], `${file}, ${name}`);
      };
      try {
        await page.goto(`${statics.origin}/join.html?room=${created.roomId}`);
        await page.waitForSelector('#join-form');
        await page.fill('#name', 'Alice Adams');
        await page.click('#join-btn');
        await page.waitForSelector('.waiting, .exam-rules');
        presenter.sendJson({ type: 'start_game' });
        if (quiz.mode === 'exam') {
          await takeExam(page, quiz, look);
          return;
        }

        for (const [index, question] of quiz.questions.entries()) {
          const number = index + 1;
          await page.waitForFunction(
            (text) => document.getElementById('question-progress')?.textContent === text &&
              (document.getElementById('submit-btn') || document.getElementById('answer-form')),
            `Question ${number} of ${quiz.questions.length}`
          );
          await look(`${String(number).padStart(2, '0')}-${question.type}`);
          // One participant: the answer closes the question.
          if (question.type === 'estimation') {
            await page.fill('#answer', String(question.correctAnswer));
            await page.click('#answer-form #submit-btn');
          } else {
            // The first accepted answer as written, without its escapes.
            if (question.type === 'short-answer') await page.fill('#answer', question.acceptedAnswers[0].replace(/\\(.)/g, '$1'));
            await page.click('#submit-btn');
          }
          await page.waitForSelector('.feedback');
          await look(`${String(number).padStart(2, '0')}-${question.type}-results`);
          presenter.sendJson({ type: 'next_question' });
        }
        await page.waitForFunction(() => document.querySelector('.results h2')?.textContent === 'Final Results');
        await look('final-results');
      } finally {
        await page.close();
        quizServer.roomManager.removeRoom(created.roomId);
      }
    });
  }
});
