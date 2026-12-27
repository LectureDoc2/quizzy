/**
 * The participant's join page, against a real server.
 *
 * The bug these guard: the page offered a bare "Join Quiz" whatever the room
 * was doing, so a student opening the link ten minutes late had no way to tell
 * the quiz was already running, nor how much they had missed.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createQuizServer } from '@quizzy/server/server.js';
import { startStaticServer, launchBrowser, openPage, tokenFor, connectSocket } from './harness.js';
import { loopbackHost, originFor } from '@quizzy/server/test/loopback.js';
import { NAME_MAX_LENGTH } from '@quizzy/core/name-rules.js';
import { pageIds, collidingMarkup, strayPictures, accessibleText } from './colliding-ids.js';

const QUIZ = {
  title: 'Networking Basics',
  secret: 'high-entropy',
  questions: [
    { type: 'multiple-choice', text: 'Pick one', options: ['TCP', 'UDP'], correctIndices: [0] },
    { type: 'estimation', text: 'Bits in an IPv6 address?', correctAnswer: 128 },
    { type: 'estimation', text: 'Bits in an IPv4 address?', correctAnswer: 32 }
  ]
};

describe('Join page (browser, full stack)', () => {
  let quizServer;
  let backendPort;
  let statics;
  let browser;
  let presenter;
  let roomId;
  const sockets = [];
  const pages = [];

  before(async () => {
    quizServer = createQuizServer({ heartbeatIntervalMs: 60_000 });
    backendPort = await quizServer.listen(0, loopbackHost());
    statics = await startStaticServer(backendPort);
    browser = await launchBrowser();
  });

  after(async () => {
    for (const ws of sockets) {
      try { ws.terminate(); } catch { /* already gone */ }
    }
    await browser?.close();
    await statics.close();
    await quizServer.close();
  });

  beforeEach(async () => {
    for (const page of pages.splice(0)) await page.close();
    for (const id of [...quizServer.roomManager.rooms.keys()]) {
      quizServer.roomManager.removeRoom(id);
    }
    presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(presenter);
    await presenter.opened;
    presenter.sendJson({
      type: 'create_room',
      presenterToken: tokenFor(`p${quizServer.roomManager.rooms.size}-${sockets.length}`, QUIZ),
      quiz: QUIZ
    });
    roomId = (await presenter.take('room_created')).roomId;
  });

  async function openJoinPage(room = roomId, { locale, query = '' } = {}) {
    const page = await openPage(browser, { locale });
    pages.push(page);
    await page.goto(`${statics.origin}/join.html?room=${room}${query}`);
    return page;
  }

  /** End the open question and go on from its results, the only place to do so. */
  async function endAndGoOn() {
    presenter.sendJson({ type: 'end_question' });
    await presenter.take('question_results');
    presenter.sendJson({ type: 'next_question' });
  }

  /** Replace the room from beforeEach with one whose quiz asks for consent. */
  async function openNamedRoom() {
    const quiz = { ...QUIZ, recordResults: 'named' };
    presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(presenter);
    await presenter.opened;
    presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`named-${sockets.length}`, quiz), quiz });
    roomId = (await presenter.take('room_created')).roomId;
  }

  /** Replace the room from beforeEach with one that asks for terms. */
  async function openShortAnswerRoom() {
    const quiz = {
      title: 'Java Terms',
      secret: 'high-entropy',
      questions: [
        {
          type: 'short-answer',
          text: 'Same name, different parameter lists?',
          acceptedAnswers: ['Overloading [of Methods]', 'Überladen [von Methoden]']
        },
        { type: 'short-answer', text: 'Which word?', acceptedAnswers: ['Größe'] }
      ]
    };
    presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(presenter);
    await presenter.opened;
    presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`terms-${sockets.length}`, quiz), quiz });
    roomId = (await presenter.take('room_created')).roomId;
  }

  /** The state of a short-answer question's input. */
  const termField = (page) =>
    page.evaluate(() => {
      const input = document.getElementById('answer');
      const hint = document.getElementById('answer-length');
      return {
        type: input.type,
        autocorrect: input.getAttribute('autocorrect'),
        autocapitalize: input.getAttribute('autocapitalize'),
        spellcheck: input.getAttribute('spellcheck'),
        maxlength: input.getAttribute('maxlength'),
        hint: hint.textContent,
        exceeded: hint.classList.contains('answer-length--exceeded'),
        disabled: document.getElementById('submit-btn').disabled
      };
    });

  const view = (page) =>
    page.evaluate(() => ({
      heading: document.getElementById('page-title').textContent.trim(),
      button: (document.getElementById('join-btn') || {}).textContent,
      detail: (document.querySelector('.room-state__detail') || {}).textContent,
      live: !!document.querySelector('.room-state__detail--live'),
      title: (document.querySelector('.room-state__title') || {}).textContent,
      hasForm: !!document.getElementById('join-form'),
      error: (document.querySelector('.error') || {}).textContent
    }));

  it('offers a plain join while the quiz is still in the lobby', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    const seen = await view(page);

    assert.strictEqual(seen.heading, 'Join Quiz');
    assert.strictEqual(seen.button, 'Join Quiz');
    assert.strictEqual(seen.title, 'Networking Basics');
    assert.match(seen.detail, /Waiting for the quiz to start/);
    assert.strictEqual(seen.live, false);
  });

  it('says the quiz is running, and how much was missed', async () => {
    presenter.sendJson({ type: 'start_game' });
    await presenter.take('game_started');
    await endAndGoOn(); // now on question 2 of 3
    await presenter.take('question_started');

    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    const seen = await view(page);

    assert.strictEqual(seen.heading, 'Quiz in progress', 'the heading still said "Join Quiz"');
    assert.strictEqual(seen.button, 'Join now');
    assert.match(seen.detail, /Question 2 of 3/);
    assert.match(seen.detail, /missed 1 question\b/);
    assert.strictEqual(seen.live, true);
  });

  it('counts the question whose results are up as missed', async () => {
    presenter.sendJson({ type: 'start_game' });
    await presenter.take('game_started');
    await endAndGoOn(); // question 2 of 3
    await presenter.take('question_started');
    presenter.sendJson({ type: 'end_question' }); // its results are up
    await presenter.take('question_results');

    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    const seen = await view(page);

    assert.match(seen.detail, /Question 2 of 3/);
    assert.match(seen.detail, /missed 2 questions\b/, 'question 2 is over and was counted as still open');
  });

  it('lets a latecomer in and shows them the question in progress', async () => {
    presenter.sendJson({ type: 'start_game' });
    await presenter.take('game_started');

    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Late Arrival');
    await page.click('#join-btn');

    await page.waitForSelector('.question__text');
    const question = await page.evaluate(() => ({
      text: document.getElementById('question-text').textContent,
      options: [...document.querySelectorAll('.option')].map((n) => n.textContent.trim())
    }));
    assert.match(question.text, /Pick one/);
    assert.deepStrictEqual(question.options, ['TCP', 'UDP']);
  });

  it('still counts down, by its own clock, with a server from before timeRemainingMs', async () => {
    const quiz = { ...QUIZ, questions: [{ ...QUIZ.questions[0], timeLimit: 60 }, QUIZ.questions[1]] };
    presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(presenter);
    await presenter.opened;
    presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`old-server-${sockets.length}`, quiz), quiz });
    roomId = (await presenter.take('room_created')).roomId;

    const page = await openPage(browser);
    pages.push(page);
    await page.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((data) => {
        const { timeRemainingMs, ...old } = JSON.parse(data);
        ws.send(JSON.stringify(old));
      });
    });
    await page.goto(`${statics.origin}/join.html?room=${roomId}`);
    await page.fill('#name', 'Alice Adams');
    await page.click('#join-btn');
    await page.waitForFunction(() => !document.getElementById('join-form'));
    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('.submit__time');
    const seconds = Number((await page.textContent('.submit__time')).match(/\d+/)?.[0]);
    assert.ok(seconds > 50 && seconds <= 60, `shows ${await page.textContent('.submit__time')}`);

    await endAndGoOn();
    await page.waitForFunction(() => /IPv6/.test(document.getElementById('content').textContent));
    assert.strictEqual((await page.textContent('#submit-btn')).trim(), 'Submit', 'no limit, no time left');
  });

  for (const [clock, offset] of [['fast', 3_600_000], ['slow', -3_600_000]]) {
    it(`counts down the time left as the server has it on a phone whose clock is an hour ${clock}`, async () => {
      const quiz = { ...QUIZ, questions: [{ ...QUIZ.questions[0], timeLimit: 60 }, QUIZ.questions[1]] };
      presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
      sockets.push(presenter);
      await presenter.opened;
      presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`clock-${sockets.length}`, quiz), quiz });
      roomId = (await presenter.take('room_created')).roomId;

      const joinWithWrongClock = async (name) => {
        const page = await openPage(browser);
        pages.push(page);
        await page.addInitScript((ms) => {
          const now = Date.now;
          Date.now = () => now() + ms;
        }, offset);
        await page.goto(`${statics.origin}/join.html?room=${roomId}`);
        await page.fill('#name', name);
        await page.click('#join-btn');
        await page.waitForFunction(() => !document.getElementById('join-form'));
        return page;
      };
      const timeLeft = async (page) => {
        await page.waitForSelector('.submit__time');
        return page.$eval('#submit-btn', (el) => ({
          seconds: Number(el.querySelector('.submit__time').textContent.match(/\d+/)[0]),
          urgent: el.classList.contains('submit--urgent')
        }));
      };

      const page = await joinWithWrongClock('Alice Adams');
      presenter.sendJson({ type: 'start_game' });
      const { seconds, urgent } = await timeLeft(page);
      assert.ok(seconds > 50 && seconds <= 60, `shows ${seconds} s of 60`);
      assert.strictEqual(urgent, false);
      await page.waitForFunction(
        (before) => Number(document.querySelector('.submit__time').textContent.match(/\d+/)[0]) < before,
        seconds, { timeout: 5000 }
      );

      // Whoever joins later sees only what is left.
      quizServer.roomManager.getRoom(roomId).currentQuestionStartTime -= 30_000;
      const late = await timeLeft(await joinWithWrongClock('Bob Brown'));
      assert.ok(late.seconds > 10 && late.seconds <= 30, `shows ${late.seconds} s of at most 30`);
    });
  }

  it('stops saying "Join Quiz" once the student is actually in the quiz', async () => {
    // The heading lives outside #content, so no render* method touches it; it
    // stayed on "Join Quiz" above the question the student was answering.
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Present Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');

    let seen = await view(page);
    assert.strictEqual(seen.heading, 'Networking Basics', 'heading still said "Join Quiz" after joining');

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('.question__text');
    seen = await view(page);
    assert.strictEqual(seen.heading, 'Networking Basics', 'heading reverted while answering');
    assert.strictEqual(
      await page.title(),
      'Networking Basics',
      'the browser tab still said "Join Quiz"'
    );
  });

  it('keeps the quiz name in the heading through to the final results', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Steady Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('.question__text');
    for (let i = 0; i < 2; i++) {
      await endAndGoOn();
      await presenter.take('question_started');
    }
    await endAndGoOn(); // ends the quiz
    await page.waitForSelector('.results > h2');

    const seen = await view(page);
    assert.strictEqual(seen.heading, 'Networking Basics');
  });

  it('shows the closed question with the verdict on the student\'s answer', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Curious Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('.option');
    await page.click('.option[data-index="1"]');
    await page.click('#submit-btn'); // the only participant: the question closes
    await page.waitForSelector('.feedback');

    const choice = await page.evaluate(() => ({
      question: document.querySelector('.feedback__question').textContent.trim(),
      verdict: document.querySelector('.feedback__verdict').textContent.trim(),
      selected: [...document.querySelectorAll('.feedback__option')]
        .map((o) => o.classList.contains('option--selected')),
      verdictBelowOptions: !!document.querySelector('.feedback__options + .feedback__verdict'),
      verdictColor: getComputedStyle(document.querySelector('.feedback__verdict')).color
    }));
    assert.strictEqual(choice.question, 'Pick one');
    assert.strictEqual(choice.verdict, 'Not quite.');
    assert.deepStrictEqual(choice.selected, [false, true],
      'only the student\'s own choice is marked, never the correct one');
    assert.ok(choice.verdictBelowOptions, 'the verdict goes below the options');
    assert.strictEqual(choice.verdictColor, 'rgb(185, 28, 28)', '"Not quite." is red');

    presenter.sendJson({ type: 'next_question' });
    await page.waitForSelector('#answer');
    await page.fill('#answer', '120');
    await page.click('#answer-form #submit-btn');
    await page.waitForSelector('.feedback__estimate');

    const estimate = await page.evaluate(() => ({
      verdict: document.querySelector('.feedback__verdict').textContent.trim(),
      detail: document.querySelector('.feedback__estimate').textContent.trim(),
      verdictColor: getComputedStyle(document.querySelector('.feedback__verdict')).color
    }));
    assert.strictEqual(estimate.verdict, 'Yours was the only estimate.');
    assert.strictEqual(estimate.verdictColor, 'rgb(21, 128, 61)', 'a scoring estimate is green');
    assert.strictEqual(estimate.detail, 'Your answer: 120');
  });

  it('answers every type of question whose markup uses the ids of the page', async () => {
    // Selectors below name the tag, so that they never pick one of the
    // pictures: those carry the same ids.
    const ids = pageIds('join.html', 'js/quiz-client.js', 'js/answer-fields.js');
    const markup = collidingMarkup(ids);
    const quiz = {
      title: 'Colliding IDs',
      secret: 'high-entropy',
      showCorrectAnswers: true,
      questions: [
        {
          type: 'multiple-choice', text: `Pick one ${markup}`, timeLimit: 60,
          options: [`TCP ${markup}`, `UDP ${markup}`], correctIndices: [0]
        },
        { type: 'estimation', text: `Bits in an IPv6 address? ${markup}`, correctAnswer: 128 },
        { type: 'short-answer', text: `Reliable transport? ${markup}`, acceptedAnswers: ['TCP'] },
        { type: 'ordering', text: `Order the layers ${markup}`, options: [`Link ${markup}`, `Internet ${markup}`, `Transport ${markup}`] }
      ]
    };
    presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(presenter);
    await presenter.opened;
    presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`ids-${sockets.length}`, quiz), quiz });
    const room = await presenter.take('room_created');
    // A second participant who never answers: each question stays open after
    // the student has answered, until the presenter ends it.
    const quiet = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(quiet);
    await quiet.opened;
    quiet.sendJson({ type: 'join_room', roomId: room.roomId, name: 'Quiet Student' });
    await quiet.take('joined');

    const page = await openJoinPage(room.roomId);
    await page.fill('input#name', 'Present Student');
    await page.click('button#join-btn');
    await page.waitForSelector('.waiting');

    const screen = async () => ({
      stray: await page.evaluate(strayPictures, ids),
      ...await page.evaluate(() => ({
        progress: document.querySelector('span#question-progress').textContent,
        submit: document.querySelector('button#submit-btn').textContent.trim(),
        note: document.querySelector('p#resubmit-note').hidden
      }))
    });
    const answered = async (number) => {
      await page.waitForSelector('button#submit-btn.submit--done');
      const seen = await screen();
      assert.deepStrictEqual(seen.stray, [], 'no picture outside the question');
      assert.strictEqual(seen.progress, `Question ${number} of 4`);
      assert.strictEqual(seen.submit, 'Submitted ✓');
      assert.strictEqual(seen.note, false, 'the note that the answer may change shows');
      presenter.sendJson({ type: 'end_question' });
      await page.waitForSelector('.feedback__verdict');
      assert.deepStrictEqual(await page.evaluate(strayPictures, ids), [],
        'no picture outside the question in the results');
      return (await page.textContent('.feedback__verdict')).trim();
    };

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('#question-text[data-quiz-markup] svg');
    assert.match(await page.textContent('button#submit-btn .submit__time'), /\d+ s/);
    await page.click('#options > .option[data-index="0"]');
    await page.click('button#submit-btn');
    assert.strictEqual(await answered(1), 'Correct!');

    presenter.sendJson({ type: 'next_question' });
    await page.fill('input#answer', '128');
    await page.press('input#answer', 'Enter');
    assert.strictEqual(await answered(2), 'Yours was the only estimate.');

    presenter.sendJson({ type: 'next_question' });
    await page.waitForFunction(() => document.querySelector('p#answer-length')?.textContent.startsWith('Expected length'));
    // The field's description is the page's hint, not a picture with its id.
    assert.strictEqual((await accessibleText(page, 'input#answer')).description, 'Expected length: 3 characters');
    await page.fill('input#answer', 'TCP');
    await page.click('button#submit-btn');
    assert.strictEqual(await answered(3), 'Correct!');

    presenter.sendJson({ type: 'next_question' });
    await page.waitForSelector('ol#ordering');
    assert.strictEqual((await accessibleText(page, 'ol#ordering')).description,
      (await page.textContent('p#ordering-hint')).trim());
    await page.click('ol#ordering > .ordering__item:first-child [data-move="1"]');
    assert.match(await page.textContent('p#ordering-status'), /position 2 of 3/);
    await page.click('button#submit-btn');
    assert.match(await answered(4), /^(Correct!|Not quite\.)$/);
  });

  it('submits a choice when an SVG uses the answer-form ID', async () => {
    const text = 'Pick one <svg id="answer-form" width="12" height="12"><circle cx="6" cy="6" r="4"/></svg>';
    const quiz = { ...QUIZ, questions: [{ ...QUIZ.questions[0], text }] };
    presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(presenter);
    await presenter.opened;
    presenter.sendJson({ type: 'create_room', presenterToken: tokenFor('svg-id', quiz), quiz });
    const room = await presenter.take('room_created');
    const page = await openJoinPage(room.roomId);
    await page.fill('#name', 'Present Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('#question-text svg#answer-form');
    await page.click('.option[data-index="0"]');
    await page.click('#submit-btn');
    await page.waitForSelector('.feedback__verdict--correct', { timeout: 3000 });
  });

  it('shows every student the options in an order of their own with randomOrder: true, and scores what they ticked', async () => {
    const quiz = {
      title: 'Shuffled',
      secret: 'high-entropy',
      questions: [{
        type: 'multiple-choice',
        randomOrder: true,
        text: 'Which are connection-oriented?',
        options: ['TCP', 'UDP', 'SCTP', 'QUIC', 'ICMP', 'ARP', 'DCCP'],
        correctIndices: [0, 2]
      }],
      showCorrectAnswers: true
    };
    presenter = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(presenter);
    await presenter.opened;
    presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`shuffled-${sockets.length}`, quiz), quiz });
    roomId = (await presenter.take('room_created')).roomId;

    const students = [];
    for (const name of ['Alice Adams', 'Bob Brown', 'Carol Clark']) {
      const page = await openJoinPage();
      await page.waitForSelector('#join-form');
      await page.fill('#name', name);
      await page.click('#join-btn');
      await page.waitForSelector('.waiting');
      students.push(page);
    }
    presenter.sendJson({ type: 'start_game' });

    const shownOptions = (page) => page.evaluate(() =>
      [...document.querySelectorAll('.option')].map((n) => n.textContent.trim()));
    const orders = [];
    for (const page of students) {
      await page.waitForSelector('.option');
      orders.push(await shownOptions(page));
    }
    for (const order of orders) assert.deepStrictEqual([...order].sort(), [...quiz.questions[0].options].sort());
    // 5040 orders of seven options: three students all sharing one is out of the question.
    assert.ok(new Set(orders.map((order) => order.join())).size > 1, orders.join(' / '));

    // Each ticks TCP and SCTP, wherever they are; the last to submit closes the question.
    for (const page of students) {
      await page.locator('.option', { hasText: /^TCP$/ }).click();
      await page.locator('.option', { hasText: /^SCTP$/ }).click();
      await page.click('#submit-btn');
    }
    for (const [i, page] of students.entries()) {
      await page.waitForSelector('.feedback');
      const feedback = await page.evaluate(() => ({
        verdict: document.querySelector('.feedback__verdict').textContent.trim(),
        options: [...document.querySelectorAll('.feedback__option')].map((o) => ({
          text: o.firstChild.textContent.trim(),
          selected: o.classList.contains('option--selected'),
          expected: o.classList.contains('feedback__option--expected')
        }))
      }));
      assert.strictEqual(feedback.verdict, 'Correct!');
      // The results show the options as this student saw them, with their own ticks.
      assert.deepStrictEqual(feedback.options.map((o) => o.text), orders[i]);
      for (const option of feedback.options) {
        const correct = option.text === 'TCP' || option.text === 'SCTP';
        assert.strictEqual(option.selected, correct, option.text);
        assert.strictEqual(option.expected, correct, option.text);
      }
    }
  });

  it('asks for a term with its expected length, and holds back one that is too long', async () => {
    await openShortAnswerRoom();
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Curious Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('#answer-length');

    let field = await termField(page);
    assert.deepStrictEqual(field, {
      type: 'text',
      autocorrect: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      maxlength: null, // it would count the raw input, spaces included
      // "Überladen" 9, "Overloading" 11.
      hint: 'Expected length: 9–11 characters',
      exceeded: false,
      disabled: false
    });

    // maxLength is 26: "Ueberladen von Methoden", 23, plus 10 %.
    await page.fill('#answer', 'x'.repeat(27));
    field = await termField(page);
    assert.strictEqual(field.hint, 'Longer than any expected answer');
    assert.ok(field.exceeded && field.disabled, 'a too-long answer cannot be sent');

    // The space a phone keyboard leaves after a word does not count.
    await page.fill('#answer', 'x'.repeat(26) + ' ');
    field = await termField(page);
    assert.strictEqual(field.hint, 'Expected length: 9–11 characters');
    assert.ok(!field.exceeded && !field.disabled);

    await page.fill('#answer', 'Ueberladen ');
    await page.click('#submit-btn'); // the only participant: the question closes
    await page.waitForSelector('.feedback__answer');
    const right = await page.evaluate(() => ({
      detail: document.querySelector('.feedback__answer').textContent.trim(),
      verdict: document.querySelector('.feedback__verdict').textContent.trim()
    }));
    assert.deepStrictEqual(right, { detail: 'Your answer: Ueberladen', verdict: 'Correct!' });

    // A single expected length, and room for the umlaut written out.
    presenter.sendJson({ type: 'next_question' });
    await page.waitForFunction(() => document.getElementById('answer-length')?.textContent.includes('5'));
    await page.fill('#answer', 'Groesse');
    field = await termField(page);
    assert.strictEqual(field.hint, 'Expected length: 5 characters');
    assert.ok(!field.disabled, '"Groesse" fits wherever "Größe" does');
  });

  it('shows a student their own short answer as text, in German', async () => {
    await openShortAnswerRoom();
    const page = await openJoinPage(roomId, { locale: 'de-DE' });
    const hits = [];
    await page.exposeFunction('_h', (what) => hits.push(what));
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Neugierige Studentin');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('#answer-length');
    assert.strictEqual((await termField(page)).hint, 'Erwartete Länge: 9–11 Zeichen');

    const payload = '<img src=x onerror=_h(1)>'; // within maxLength (26)
    await page.fill('#answer', payload);
    await page.click('#submit-btn');
    await page.waitForSelector('.feedback__answer');
    const wrong = await page.evaluate(() => ({
      detail: document.querySelector('.feedback__answer').textContent.trim(),
      verdict: document.querySelector('.feedback__verdict').textContent.trim(),
      injected: document.querySelectorAll('.feedback img').length
    }));
    assert.deepStrictEqual(wrong, {
      detail: `Ihre Antwort: ${payload}`,
      verdict: 'Leider nicht ganz.',
      injected: 0
    });
    assert.deepStrictEqual(hits, []);
  });

  it('turns the verdict round when the lecturer accepts the answer after all', async () => {
    await openShortAnswerRoom();
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Curious Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');

    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('#answer-length');
    await page.fill('#answer', 'Overload');
    await page.click('#submit-btn');
    await page.waitForSelector('.feedback__verdict--wrong');
    const verdict = () => page.evaluate(() => ({
      verdict: document.querySelector('.feedback__verdict').textContent.trim(),
      stats: document.querySelector('.my-stats').textContent.trim()
    }));
    assert.deepStrictEqual(await verdict(), { verdict: 'Not quite.', stats: 'Your rank: 1 | Score: 0' });

    presenter.sendJson({ type: 'accept_answer', questionIndex: 0, answer: 'overload' });
    await page.waitForSelector('.feedback__verdict--correct');
    assert.deepStrictEqual(await verdict(), {
      verdict: 'Correct! Your lecturer accepted this answer.',
      stats: 'Your rank: 1 | Score: 100'
    });
  });

  it('tells a student the quiz has finished rather than blaming the room code', async () => {
    presenter.sendJson({ type: 'start_game' });
    await presenter.take('game_started');
    for (let i = 0; i < 2; i++) {
      await endAndGoOn();
      await presenter.take('question_started');
    }
    const ended = presenter.take('game_ended');
    await endAndGoOn();
    await ended;

    const page = await openJoinPage();
    await page.waitForSelector('.error');
    const seen = await view(page);
    // The status query stays opaque, so this is the generic message; the
    // specific one is reserved for a real join attempt (see server.test.js).
    assert.ok(!seen.hasForm, 'a finished quiz must not offer a join form');
    assert.match(seen.error, /Unable to open that session/);
  });

  it('sends no estimate that is not a finite number, and shows the largest as a power of ten', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Curious Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');
    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('.option');
    presenter.sendJson({ type: 'end_question' });
    await page.waitForSelector('.feedback');
    presenter.sendJson({ type: 'next_question' });
    await page.waitForSelector('#answer');

    const submit = '#answer-form #submit-btn';
    const room = quizServer.roomManager.getRoom(roomId);
    for (const typed of ['1e309', '-1e309', '1e99999']) {
      await page.fill('#answer', typed);
      assert.strictEqual(await page.textContent('#answer-reading'), 'Too large a number.');
      assert.ok(await page.$eval(submit, (b) => b.disabled), `${typed} cannot be submitted`);
      // Enter sends the form even so; the page must still hold it back.
      await page.press('#answer', 'Enter');
    }
    await page.fill('#answer', '');
    await page.press('#answer', 'Enter');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.strictEqual(room.currentAnswers.size, 0, 'nothing was sent');
    assert.strictEqual(await page.$eval(submit, (b) => b.textContent.trim()), 'Submit', 'still to be submitted');
    await page.fill('#answer', '1.7976931348623157e308');
    await page.click(submit);
    await page.waitForSelector('.feedback__estimate');
    const detail = await page.$eval('.feedback__estimate', (el) => el.textContent.trim());
    assert.strictEqual(detail, 'Your answer: 1.797693135\u00A0×\u00A010³⁰⁸');
  });

  it('takes a decimal comma or point in an estimate, and says how a number with one counts', async () => {
    const page = await openJoinPage(roomId, { locale: 'de-DE' });
    await page.waitForSelector('#join-form');
    await page.fill('#name', 'Komma Student');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');
    presenter.sendJson({ type: 'start_game' });
    await page.waitForSelector('.option');
    presenter.sendJson({ type: 'end_question' });
    await page.waitForSelector('.feedback');
    presenter.sendJson({ type: 'next_question' });
    await page.waitForSelector('#answer');

    // A text field with a number pad: type="number" drops a comma the
    // browser's language does not use, which made "19,5" into 195.
    const field = await page.$eval('#answer', (input) => ({
      type: input.type, inputmode: input.inputMode, autocorrect: input.getAttribute('autocorrect')
    }));
    assert.deepStrictEqual(field, { type: 'text', inputmode: 'decimal', autocorrect: 'off' });

    const reading = async (typed) => {
      await page.fill('#answer', typed);
      return page.evaluate(() => ({
        text: document.getElementById('answer-reading').textContent,
        warning: document.getElementById('answer-reading').classList.contains('answer-length--exceeded'),
        disabled: document.getElementById('submit-btn').disabled
      }));
    };
    assert.deepStrictEqual(await reading('128'), { text: '', warning: false, disabled: false },
      'a whole number needs no explanation');
    assert.deepStrictEqual(await reading('1.000'), { text: 'Zählt als 1', warning: false, disabled: false },
      'a point is a decimal mark, even in German');
    assert.deepStrictEqual(await reading(' 1 234,5 '), { text: 'Zählt als 1234,5', warning: false, disabled: false });
    assert.deepStrictEqual(await reading('12 345 678'), { text: 'Zählt als 12.345.678', warning: false, disabled: false });
    assert.deepStrictEqual(await reading('\u22125'), { text: '', warning: false, disabled: false },
      'the typographic minus is a minus');
    // A space separates groups of three digits, and nothing else: "19 5" is
    // two numbers, not 195.
    for (const typed of ['1.000,5', '12a', '1,2,3', ',', '19 5', '1 e 3', '1234 567', '1 234 56', '1, 5']) {
      assert.deepStrictEqual(await reading(typed), {
        text: 'Keine Zahl: Geben Sie Ziffern ein, für Dezimalstellen mit Punkt oder Komma.',
        warning: true,
        disabled: true
      }, `${typed} is no number`);
    }
    assert.strictEqual((await accessibleText(page, 'input#answer')).description,
      'Keine Zahl: Geben Sie Ziffern ein, für Dezimalstellen mit Punkt oder Komma.');

    // The iPhone's number pad has no minus key: the button changes the sign,
    // and leaves the focus in the field, so the number pad stays open.
    const sign = await page.$eval('#answer-sign', (b) => ({ label: b.getAttribute('aria-label'), text: b.textContent }));
    assert.deepStrictEqual(sign, { label: 'Vorzeichen wechseln (plus oder minus)', text: '±' });
    await reading('127,5');
    await page.focus('#answer');
    await page.click('#answer-sign');
    assert.strictEqual(await page.inputValue('#answer'), '-127,5');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'answer', 'the field keeps the focus');
    assert.strictEqual(await page.textContent('#answer-reading'), 'Zählt als -127,5');
    await page.click('#answer-sign');
    assert.strictEqual(await page.inputValue('#answer'), '127,5');
    await page.fill('#answer', '+3');
    await page.click('#answer-sign');
    assert.strictEqual(await page.inputValue('#answer'), '-3');
    await page.fill('#answer', '');
    await page.click('#answer-sign');
    assert.strictEqual(await page.inputValue('#answer'), '-', 'a sign before the number is typed');
    assert.ok(await page.$eval('#submit-btn', (b) => b.disabled), 'a sign alone is no number');

    // The only student: the answer closes the question.
    await page.type('#answer', '19,5');
    await page.press('#answer', 'Enter');
    await page.waitForSelector('.feedback__estimate');
    assert.strictEqual((await page.textContent('.feedback__estimate')).trim(), 'Ihre Antwort: -19,5');
  });

  it('shows a hostile room code, practice id or language as text and nothing else', async () => {
    const hostile = [
      '<img src=x onerror="window.__pwned=1">', '"><script>window.__pwned=1</script>', 'x'.repeat(10_000),
      '\u202Eevil', '%00', '../../etc/passwd', 'ABC%20123'
    ];
    for (const value of hostile) {
      const query = encodeURIComponent(value);
      for (const path of [`join.html?room=${query}`, `join.html?practice=${query}`, `join.html?room=ZZZZZZ&lang=${query}`]) {
        const page = await openPage(browser);
        pages.push(page);
        await page.goto(`${statics.origin}/${path}`);
        await page.waitForSelector('.error, .practice-actions');
        const seen = await page.evaluate(() => ({
          pwned: window.__pwned === 1,
          injected: document.querySelectorAll('#content img, #content script').length,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
        }));
        assert.deepStrictEqual(seen, { pwned: false, injected: 0, overflow: false }, `${path.slice(0, 60)}`);
        await page.close();
        pages.pop();
      }
    }
  });

  it('lets a student join with a name typed as letters and separate accents', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    const typed = 'Jose\u0301 Nu\u0301n\u0303ez';
    await page.fill('#name', typed);
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');
    const { name } = await presenter.take('participant_joined');
    assert.strictEqual(name, typed.normalize('NFC'));
  });

  it('counts a pasted name as composed, not by the characters it was typed with', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    // No maxlength: the browser would count code units before NFC, and cut
    // a name typed with separate accents short.
    assert.strictEqual(await page.getAttribute('#name', 'maxlength'), null);
    await page.fill('#name', 'e\u0301'.repeat(NAME_MAX_LENGTH + 1));
    await page.click('#join-btn');
    await page.waitForFunction(() => document.getElementById('name-error')?.hidden === false);
    assert.match(await page.textContent('#name-error'), new RegExp(String(NAME_MAX_LENGTH)));
    const longest = 'e\u0301'.repeat(NAME_MAX_LENGTH);
    await page.fill('#name', longest);
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');
    const { name } = await presenter.take('participant_joined');
    assert.strictEqual(name, longest.normalize('NFC'));
  });

  it('shows an unknown room code the same generic message', async () => {
    const page = await openJoinPage('ZZZZZZ');
    await page.waitForSelector('.error');
    const seen = await view(page);
    assert.match(seen.error, /Unable to open that session/);
  });

  describe('consent to named results', () => {
    const consentShows = (page, fragment) =>
      page.waitForFunction(
        (f) => {
          const el = document.getElementById('consent-status');
          return !el.hidden && el.textContent.includes(f);
        },
        fragment,
        { timeout: 3000 }
      );

    async function joinNamed(name, tick) {
      const page = await openJoinPage();
      await page.waitForSelector('#join-form');
      if (tick) await page.check('#consent');
      await page.fill('#name', name);
      await page.click('#join-btn');
      await page.waitForSelector('.waiting');
      return page;
    }

    it('is not offered unless the quiz asks for it', async () => {
      const page = await openJoinPage();
      await page.waitForSelector('#join-form');
      assert.strictEqual(await page.$('#consent'), null);
      await page.fill('#name', 'Plain Student');
      await page.click('#join-btn');
      await page.waitForSelector('.waiting');
      assert.strictEqual(await page.evaluate(() => document.getElementById('consent-status').hidden), true);
    });

    it('is offered unticked, and optional', async () => {
      await openNamedRoom();
      const page = await openJoinPage();
      await page.waitForSelector('#join-form');
      const box = await page.evaluate(() => {
        const input = document.getElementById('consent');
        return { checked: input.checked, required: input.required, label: input.closest('label').textContent };
      });
      assert.strictEqual(box.checked, false, 'consent must never be pre-ticked');
      assert.strictEqual(box.required, false);
      assert.match(box.label, /name and final score/);
      assert.match(box.label, /individual questions are\s+not recorded/);
    });

    it('shows the choice for the whole quiz, lets it change, and says what it was at the end', async () => {
      await openNamedRoom();
      const page = await joinNamed('Agreeing Student', true);
      await consentShows(page, 'will be included');
      const participant = () => [...quizServer.roomManager.getRoom(roomId).participants.values()][0];
      assert.strictEqual(participant().consent, true);

      await page.click('#consent-toggle');
      await consentShows(page, 'will not be recorded');
      assert.strictEqual(participant().consent, false);
      await page.click('#consent-toggle');
      await consentShows(page, 'will be included');
      assert.strictEqual(participant().consent, true);

      // Survives the question screens, which replace everything in #content.
      presenter.sendJson({ type: 'start_game' });
      await page.waitForSelector('.question__text');
      await consentShows(page, 'will be included');

      presenter.sendJson({ type: 'end_game' });
      await page.waitForSelector('.results h2');
      await consentShows(page, 'were included');
      assert.strictEqual(await page.$('#consent-toggle'), null, 'nothing left to change after the end');
    });

    it('says the result is not recorded when the box is left unticked', async () => {
      await openNamedRoom();
      const page = await joinNamed('Private Student', false);
      await consentShows(page, 'will not be recorded');
      assert.strictEqual(
        [...quizServer.roomManager.getRoom(roomId).participants.values()][0].consent,
        false
      );
      presenter.sendJson({ type: 'start_game' });
      await page.waitForSelector('.question__text');
      presenter.sendJson({ type: 'end_game' });
      await consentShows(page, 'was not recorded');
    });
  });

  it('keeps a rejected name on the form instead of wiping the page', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    // Passes the client-side pattern check but is refused by the server.
    await page.fill('#name', 'Adolf Hitler');
    await page.click('#join-btn');
    await page.waitForFunction(
      () => {
        const el = document.getElementById('name-error');
        return el && !el.hidden && el.textContent.length > 0;
      },
      { timeout: 3000 }
    );
    const stillThere = await page.evaluate(() => !!document.getElementById('join-form'));
    assert.ok(stillThere, 'the form should survive a rejected name');

    // The error was about the name sent; changing it takes the error away.
    await page.type('#name', 'x');
    assert.strictEqual(await page.$eval('#name-error', (el) => el.hidden), true);
  });

  it('gives a touch screen no sticky hover and no double-tap zoom', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    // After a tap, :hover stays on the element under the finger: on the next
    // question an option there would look chosen.
    const unguarded = await page.evaluate(() => {
      const found = [];
      const walk = (rules, guarded) => {
        for (const rule of rules) {
          const isMedia = rule instanceof CSSMediaRule;
          const inside = guarded || (isMedia && /\(hover:\s*hover\)/.test(rule.conditionText));
          if (rule instanceof CSSStyleRule && rule.selectorText.includes(':hover') && !inside) found.push(rule.selectorText);
          if (rule.cssRules) walk(rule.cssRules, inside);
        }
      };
      for (const sheet of document.styleSheets) walk(sheet.cssRules, false);
      return found;
    });
    assert.deepStrictEqual(unguarded, [], 'a :hover rule outside @media (hover: hover)');
    assert.strictEqual(await page.$eval('#join-btn', (b) => getComputedStyle(b).touchAction), 'manipulation');
  });

  it('leaves a name as the student types it: no autocorrect, no spellcheck', async () => {
    const page = await openJoinPage();
    await page.waitForSelector('#join-form');
    const field = await page.$eval('#name', (input) => ({
      autocomplete: input.getAttribute('autocomplete'),
      autocapitalize: input.getAttribute('autocapitalize'),
      autocorrect: input.getAttribute('autocorrect'),
      spellcheck: input.spellcheck
    }));
    assert.deepStrictEqual(field, { autocomplete: 'off', autocapitalize: 'words', autocorrect: 'off', spellcheck: false });
  });

  describe('in the student\'s language', () => {
    it('speaks German to a German browser, the consent and privacy texts included', async () => {
      await openNamedRoom();
      const page = await openJoinPage(roomId, { locale: 'de-DE' });
      await page.waitForSelector('#join-form');
      const seen = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        title: document.title,
        heading: document.getElementById('page-title').textContent,
        room: document.querySelector('.room-code').textContent.replace(/\s+/g, ' ').trim(),
        button: document.getElementById('join-btn').textContent,
        placeholder: document.getElementById('name').placeholder,
        consent: document.getElementById('consent').closest('label').textContent.trim(),
        privacy: document.getElementById('join-privacy').textContent.replace(/\s+/g, ' ').trim()
      }));
      assert.deepStrictEqual(
        { lang: seen.lang, title: seen.title, heading: seen.heading, button: seen.button },
        { lang: 'de', title: 'Am Quiz teilnehmen', heading: 'Am Quiz teilnehmen', button: 'Teilnehmen' }
      );
      assert.strictEqual(seen.room, `Raum: ${roomId}`);
      assert.strictEqual(seen.placeholder, 'Geben Sie Ihren Namen ein');
      assert.match(seen.consent, /^Optional: Ich willige ein, dass mein Name und meine Endpunktzahl/);
      assert.match(seen.privacy, /zufälligen Sitzungsschlüssel/);
      assert.match(seen.privacy, /wenn Sie das Kästchen oben ankreuzen\.$/);

      // Refused by the server, which sends a code; the page says it in German.
      await page.fill('#name', 'Adolf Hitler');
      await page.click('#join-btn');
      await page.waitForFunction(
        () => document.getElementById('name-error').textContent === 'Dieser Name ist nicht erlaubt.',
        { timeout: 3000 }
      );

      await page.check('#consent');
      await page.fill('#name', 'Erika Mustermann');
      await page.click('#join-btn');
      await page.waitForFunction(
        () => document.getElementById('consent-status').textContent.includes('werden in die Ergebnisse aufgenommen'),
        { timeout: 3000 }
      );
      assert.strictEqual(
        await page.evaluate(() => document.getElementById('consent-toggle').textContent),
        'Einwilligung widerrufen'
      );
    });

    it('says how much a latecomer has missed, in German', async () => {
      presenter.sendJson({ type: 'start_game' });
      await presenter.take('game_started');
      await endAndGoOn();
      await presenter.take('question_started');
      const page = await openJoinPage(roomId, { locale: 'de-DE' });
      await page.waitForSelector('.room-state__detail--live');
      const seen = await view(page);
      assert.strictEqual(seen.heading, 'Das Quiz läuft bereits');
      assert.strictEqual(seen.button, 'Jetzt teilnehmen');
      assert.match(seen.detail, /^Frage 2 von 3 – Sie haben 1 Frage verpasst/);
    });

    it('lets ?lang= override the browser', async () => {
      const page = await openJoinPage(roomId, { locale: 'de-DE', query: '&lang=en' });
      await page.waitForSelector('#join-form');
      const seen = await view(page);
      assert.strictEqual(await page.evaluate(() => document.documentElement.lang), 'en');
      assert.strictEqual(seen.heading, 'Join Quiz');
      assert.strictEqual(seen.detail, 'Waiting for the quiz to start.');
    });
  });
});
