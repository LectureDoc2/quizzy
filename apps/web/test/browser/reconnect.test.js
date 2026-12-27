/**
 * Participant reattach, end to end: a real join page in Chromium, the real
 * server behind the same /ws proxy production uses, and connections dropped the
 * way a wifi handover drops them -- from the server's side, with the page left
 * loaded.
 *
 * What these guard: before reattach, any dropped socket ended the quiz for that
 * student ("Connection lost. Please refresh the page."), and refreshing made
 * them a new participant with a score of zero. See PARTICIPANT-REATTACH.md.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createQuizServer } from '@quizzy/server/server.js';
import { startStaticServer, launchBrowser, openPage, tokenFor, connectSocket } from './harness.js';
import { loopbackHost, originFor } from '@quizzy/server/test/loopback.js';

const QUIZ = {
  title: 'Reconnect Quiz',
  secret: 'high-entropy',
  questions: [
    { type: 'multiple-choice', text: 'Pick TCP', options: ['TCP', 'UDP'], correctIndices: [0] },
    { type: 'multiple-choice', text: 'Pick UDP', options: ['TCP', 'UDP'], correctIndices: [1] },
    { type: 'estimation', text: 'Bits in an IPv4 address?', correctAnswer: 32 }
  ]
};

/** Long enough for the first backoff step (at most 1.5 s) plus some slack. */
const RECONNECT_TIMEOUT = 6000;

describe('Participant reattach (browser, full stack)', () => {
  let quizServer;
  let backendPort;
  let statics;
  let browser;
  let presenter;
  let presenterToken;
  let roomId;
  let roomCounter = 0;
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
    presenter = await socket();
    presenterToken = tokenFor(`reconnect-${roomCounter++}`, QUIZ);
    presenter.sendJson({ type: 'create_room', presenterToken, quiz: QUIZ });
    roomId = (await presenter.take('room_created')).roomId;
  });

  async function socket() {
    const ws = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(ws);
    await ws.opened;
    return ws;
  }

  /** A second participant on a plain socket, so a question is not closed by the page's answer alone. */
  async function joinBob() {
    const bob = await socket();
    bob.sendJson({ type: 'join_room', roomId, name: 'Bob Brown' });
    await bob.take('joined');
    return bob;
  }

  async function newPage() {
    const page = await openPage(browser);
    pages.push(page);
    return page;
  }

  async function joinInPage(name = 'Alice Adams', page = null) {
    page = page || await newPage();
    await page.goto(`${statics.origin}/join.html?room=${roomId}`);
    await page.waitForSelector('#join-form');
    await page.fill('#name', name);
    await page.click('#join-btn');
    await page.waitForFunction(() => !document.getElementById('join-form'));
    return page;
  }

  const room = () => quizServer.roomManager.getRoom(roomId);

  function participantNamed(name) {
    for (const [ws, p] of room().participants) {
      if (p.name === name) return { ws, participant: p };
    }
    return null;
  }

  /** Drop the page's connection from the far end, the way a wifi handover does. */
  function dropConnection(name = 'Alice Adams') {
    const found = participantNamed(name);
    assert.ok(found, `${name} is not connected`);
    found.ws.terminate();
    return found.participant;
  }

  const bannerShown = (page) =>
    page.waitForFunction(() => !document.getElementById('connection-banner').hidden, null, { timeout: 3000 });

  const reconnected = (page) =>
    page.waitForFunction(
      () => document.getElementById('connection-banner').hidden &&
        !document.getElementById('content').classList.contains('content--stale'),
      null,
      { timeout: RECONNECT_TIMEOUT }
    );

  const text = (page, selector) =>
    page.evaluate((s) => (document.querySelector(s) || {}).textContent || '', selector);

  const stored = (page) =>
    page.evaluate(() => ({
      session: Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)])),
      local: Object.keys(localStorage),
      cookie: document.cookie
    }));

  async function startGame() {
    presenter.sendJson({ type: 'start_game' });
    await presenter.take('game_started');
  }

  it('reconnects by itself mid-question, as the same participant, keeping the selection', async () => {
    const bob = await joinBob();
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');
    await page.click('.option[data-index="0"]');

    const before = dropConnection();
    await bannerShown(page);
    assert.strictEqual(
      await page.evaluate(() => document.getElementById('content').inert),
      true,
      'the stale screen must not take an answer it cannot send'
    );
    await reconnected(page);

    const after = participantNamed('Alice Adams');
    assert.ok(after, 'the page did not come back');
    assert.strictEqual(after.participant.id, before.id, 'came back as somebody new');
    assert.strictEqual(room().getLeaderboard().length, 2, 'a reconnect minted a second participant');
    assert.deepStrictEqual(
      await page.evaluate(() => [...document.querySelectorAll('.option--selected')].map((n) => n.dataset.index)),
      ['0'],
      'the student lost the option they had already picked'
    );

    await page.click('#submit-btn');
    bob.sendJson({ type: 'submit_answer', answer: [1] });
    await page.waitForSelector('.results');
    assert.match(await text(page, '.my-stats'), /Score: 100/);
  });

  describe('the time left of a question that stays on screen', () => {
    /** Alice on a question of 60 s, on a phone whose clock a test can move. */
    async function onTimedQuestion() {
      const quiz = { ...QUIZ, questions: [{ ...QUIZ.questions[0], timeLimit: 60 }, ...QUIZ.questions.slice(1)] };
      presenter = await socket();
      presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`reconnect-${roomCounter++}`, quiz), quiz });
      roomId = (await presenter.take('room_created')).roomId;

      const page = await newPage();
      await page.addInitScript(() => {
        window.clockOffset = -3_600_000; // an hour slow
        const now = Date.now;
        Date.now = () => now() + window.clockOffset;
      });
      await joinInPage('Alice Adams', page);
      await startGame();
      await page.waitForSelector('.submit__time');
      await page.click('.option[data-index="0"]');
      return page;
    }

    const secondsLeft = async (page) => Number((await text(page, '.submit__time')).match(/\d+/)[0]);

    /** Wait until the page shows at most `most` seconds, or at least `least`. */
    const shows = (page, { least = 0, most = 60 }) => page.waitForFunction(
      ([from, to]) => {
        const seconds = Number(document.querySelector('.submit__time').textContent.match(/\d+/)[0]);
        return seconds >= from && seconds <= to;
      },
      [least, most], { timeout: 3000 }
    );

    async function dropAndReturn(page) {
      dropConnection();
      await bannerShown(page);
      await reconnected(page);
    }

    it('is taken from the server again after a reconnect', async () => {
      const page = await onTimedQuestion();
      assert.ok(await secondsLeft(page) > 50);

      // The server has less time left than the phone has counted down.
      room().currentQuestionStartTime -= 30_000;
      await dropAndReturn(page);
      await shows(page, { least: 10, most: 30 });
      assert.strictEqual(await page.$$eval('.option--selected', (all) => all.length), 1, 'the question was drawn anew');
    });

    it('starts again after a reconnect if it had run out', async () => {
      const page = await onTimedQuestion();
      room().currentQuestionStartTime -= 60_000;
      await dropAndReturn(page);
      await shows(page, { most: 0 });

      room().currentQuestionStartTime += 40_000;
      await dropAndReturn(page);
      await shows(page, { least: 20, most: 40 });
      const before = await secondsLeft(page);
      await shows(page, { least: 20, most: before - 1 });
      assert.strictEqual(await page.$$eval('.option--selected', (all) => all.length), 1);
    });

    it('does not jump when the phone corrects its clock', async () => {
      const page = await onTimedQuestion();
      const before = await secondsLeft(page);
      await page.evaluate(() => { window.clockOffset = 0; });
      await shows(page, { least: before - 5, most: before - 1 });
    });

    it('goes on while the phone sleeps, although the monotonic clock then stops', async () => {
      const page = await onTimedQuestion();
      const before = await secondsLeft(page);
      const turnScreen = (off) => page.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      }, off);

      await turnScreen(true);
      await page.evaluate(() => { window.clockOffset += 20_000; }); // 20 s that performance.now() misses
      await turnScreen(false);
      await shows(page, { least: before - 25, most: before - 20 });
    });
  });

  it('keeps an answered-then-dropped student on the question, answered and still changeable', async () => {
    await joinBob();
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');
    await page.click('.option[data-index="0"]');
    await page.click('#submit-btn');
    await page.waitForFunction(() => document.getElementById('submit-btn').textContent === 'Submitted ✓');

    dropConnection();
    await bannerShown(page);
    await reconnected(page);

    assert.deepStrictEqual(
      await page.evaluate(() => [...document.querySelectorAll('.option--selected')].map((n) => n.dataset.index)),
      ['0'],
      'the answer given is still what the page shows'
    );
    assert.strictEqual(await text(page, '#submit-btn'), 'Submitted ✓');
    assert.strictEqual(await page.evaluate(() => document.getElementById('resubmit-note').hidden), false);
    assert.strictEqual(await text(page, '#notice'), '', 'nothing was lost, so nothing to say');
  });

  // Hold the next socket until the room reaches the state under test.
  // The first retry can otherwise land on either side of the grace period.
  async function reconnectAfter(page, whileAway) {
    const ready = Promise.withResolvers();
    await page.routeWebSocket(/\/ws$/, async ws => {
      await ready.promise;
      ws.connectToServer();
    });
    dropConnection();
    try {
      await bannerShown(page);
      await whileAway();
    } finally {
      ready.resolve();
    }
    await reconnected(page);
  }

  it('says which question closed while it was away', async () => {
    await joinBob();
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');

    room().answerGracePeriodMs = 0;
    await reconnectAfter(page, async () => {
      presenter.sendJson({ type: 'end_question' });
      await presenter.take('question_results');
      presenter.sendJson({ type: 'next_question' });
      await presenter.take('question_started');
    });

    await page.waitForFunction(() => /Pick UDP/.test(document.getElementById('content').textContent));
    assert.match(await text(page, '#notice'), /Question 1 closed while you were reconnecting/);
    assert.match(await text(page, '#question-progress'), /Question 2 of 3/);
  });

  /** Close the question and keep it closing until scoreNow(), so that no test races the grace period. */
  function closeQuestion() {
    room().answerGracePeriodMs = 60_000;
    presenter.sendJson({ type: 'end_question' });
  }

  async function scoreNow() {
    const closing = room();
    closing.clearQuestionTimer();
    closing.answerGracePeriodMs = 0;
    closing.closeQuestion();
    await presenter.take('question_results');
  }

  it('locks submission on reconnect during grace and waits for the verdict', async () => {
    await joinBob();
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');

    await reconnectAfter(page, async () => {
      closeQuestion();
      await presenter.take('question_closing');
    });
    await page.waitForSelector('#submit-btn.submit--closed:disabled');
    assert.strictEqual(await text(page, '#notice'), '', 'the server is still accepting answers');
    await scoreNow();
    await page.waitForSelector('.feedback__verdict--none');
    assert.match(await text(page, '.feedback'), /You did not answer this question/);
  });

  it('says so too if the connection dropped while the question was closing', async () => {
    await joinBob();
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');
    closeQuestion();
    await page.waitForSelector('#submit-btn.submit--closed');

    await reconnectAfter(page, async () => {
      await scoreNow();
      presenter.sendJson({ type: 'next_question' });
      await presenter.take('question_started');
    });

    await page.waitForFunction(() => /Pick UDP/.test(document.getElementById('content').textContent));
    assert.match(await text(page, '#notice'), /Question 1 closed while you were reconnecting/);
  });

  it('does not count questions from before a latecomer joined as missed', async () => {
    await joinBob();
    await startGame();
    room().answerGracePeriodMs = 0;
    for (let i = 0; i < 2; i++) {
      presenter.sendJson({ type: 'end_question' });
      await presenter.take('question_results');
      presenter.sendJson({ type: 'next_question' });
      await presenter.take('question_started');
    }
    closeQuestion();
    await presenter.take('question_closing');
    const page = await joinInPage();
    await page.waitForFunction(() => /Round closed/.test(document.getElementById('content').textContent));

    await reconnectAfter(page, scoreNow);
    await page.waitForSelector('.results');
    assert.strictEqual(await text(page, '#notice'), '', 'nothing closed that this student could have answered');
  });

  it('survives the reload button with name and score intact', async () => {
    const bob = await joinBob();
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');
    await page.click('.option[data-index="0"]');
    await page.click('#submit-btn');
    bob.sendJson({ type: 'submit_answer', answer: [1] });
    await page.waitForSelector('.results');
    const id = participantNamed('Alice Adams').participant.id;

    const before = await stored(page);
    const key = `quizzy:resume:${roomId}`;
    assert.deepStrictEqual(Object.keys(before.session), [key], 'exactly one session key, scoped to the room');
    assert.match(before.session[key], /^[A-Za-z0-9_-]{43}$/);
    assert.deepStrictEqual(before.local, [], 'nothing persistent');
    assert.strictEqual(before.cookie, '', 'no cookie');
    assert.ok(!page.url().includes(before.session[key]), 'the token must never be in the URL');

    await page.reload();
    await page.waitForSelector('.results');

    assert.match(await text(page, '.my-stats'), /Score: 100/);
    assert.strictEqual(await text(page, '#page-title'), 'Reconnect Quiz');
    assert.strictEqual(participantNamed('Alice Adams').participant.id, id);
    assert.strictEqual(room().getLeaderboard().length, 2, 'the reload minted a second participant');
    assert.ok(!page.url().includes(before.session[key]), 'the token must never be in the URL');
  });

  it('reloads onto the answered question, with the answer back and still changeable', async () => {
    await joinBob();
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');
    await page.click('.option[data-index="0"]');
    await page.click('#submit-btn');
    await page.waitForFunction(() => document.getElementById('submit-btn').textContent === 'Submitted ✓');

    await page.reload();
    await page.waitForFunction(() => document.getElementById('submit-btn')?.textContent === 'Submitted ✓');
    assert.deepStrictEqual(
      await page.evaluate(() => [...document.querySelectorAll('.option--selected')].map((n) => n.dataset.index)),
      ['0'],
      'the reload lost the answer the server holds'
    );

    await page.click('.option[data-index="0"]');
    await page.click('.option[data-index="1"]');
    await page.click('#submit-btn');
    await page.waitForFunction(() => document.getElementById('submit-btn').textContent === 'Resubmitted ✓');
    assert.deepStrictEqual(room().getShownAnswer(participantNamed('Alice Adams').participant.id), [1]);
  });

  it('forgets the session key once the quiz has ended', async () => {
    const page = await joinInPage();
    await startGame();
    await page.waitForSelector('.option');
    presenter.sendJson({ type: 'end_game' });
    await page.waitForSelector('.results h2');

    assert.deepStrictEqual((await stored(page)).session, {});
  });

  it('falls back to a fresh join, and says why, when the session has expired', async () => {
    const page = await newPage();
    await page.goto(`${statics.origin}/join.html?room=${roomId}`);
    await page.waitForSelector('#join-form');
    await page.evaluate((key) => sessionStorage.setItem(key, 'A'.repeat(43)), `quizzy:resume:${roomId}`);

    await page.reload();
    await page.waitForSelector('#join-form');
    assert.match(await text(page, '#notice'), /expired/i);
    assert.deepStrictEqual((await stored(page)).session, {}, 'a refused token must be forgotten at once');

    await page.fill('#name', 'Alice Adams');
    await page.click('#join-btn');
    await page.waitForSelector('.waiting');
    assert.strictEqual(room().getParticipantCount(), 1);
  });

  it('hands the identity to a duplicated tab and stops the original from fighting back', async () => {
    const original = await joinInPage();
    const key = `quizzy:resume:${roomId}`;
    const token = (await stored(original)).session[key];

    // Chromium's "Duplicate tab" copies sessionStorage; this is that, by hand.
    const duplicate = await newPage();
    await duplicate.goto(`${statics.origin}/join.html?room=${roomId}`);
    await duplicate.evaluate(([k, t]) => sessionStorage.setItem(k, t), [key, token]);
    await duplicate.reload();
    await duplicate.waitForFunction(() => /Waiting for the quiz/.test(document.getElementById('content').textContent));

    await original.waitForSelector('.error');
    assert.match(await text(original, '.error'), /continued in another tab/);

    // Give a misbehaving original ample time to reconnect and take it back.
    await new Promise((r) => setTimeout(r, 2500));
    assert.strictEqual(room().getParticipantCount(), 1);
    assert.match(await text(original, '.error'), /continued in another tab/);
    await startGame();
    await duplicate.waitForSelector('.option');
  });

  it('does not reconnect after being removed by the presenter', async () => {
    const page = await joinInPage();
    const { participant } = participantNamed('Alice Adams');
    presenter.sendJson({ type: 'kick_participant', participantId: participant.id });
    await page.waitForSelector('.error');

    await new Promise((r) => setTimeout(r, 2500));
    assert.match(await text(page, '.error'), /removed/);
    assert.strictEqual(room().getLeaderboard().length, 0, 'the kick was undone by a reconnect');
    assert.deepStrictEqual((await stored(page)).session, {});
  });

  it('shows the consent choice again after a reload, without keeping it on the device', async () => {
    const quiz = { ...QUIZ, recordResults: 'named' };
    presenter = await socket();
    presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`named-${roomCounter++}`, quiz), quiz });
    roomId = (await presenter.take('room_created')).roomId;

    const page = await newPage();
    const consentShows = (fragment) =>
      page.waitForFunction(
        (f) => {
          const el = document.getElementById('consent-status');
          return !el.hidden && el.textContent.includes(f);
        },
        fragment,
        { timeout: RECONNECT_TIMEOUT }
      );

    await page.goto(`${statics.origin}/join.html?room=${roomId}`);
    await page.waitForSelector('#join-form');
    await page.check('#consent');
    await page.fill('#name', 'Alice Adams');
    await page.click('#join-btn');
    await consentShows('will be included');

    const key = `quizzy:resume:${roomId}`;
    const before = await stored(page);
    assert.deepStrictEqual(Object.keys(before.session), [key], 'consent adds nothing to sessionStorage');
    assert.match(before.session[key], /^[A-Za-z0-9_-]{43}$/);
    assert.deepStrictEqual(before.local, []);
    assert.strictEqual(before.cookie, '');

    await page.reload();
    await consentShows('will be included');

    await page.click('#consent-toggle');
    await consentShows('will not be recorded');
    await page.reload();
    await consentShows('will not be recorded');
    assert.deepStrictEqual(Object.keys((await stored(page)).session), [key]);
  });

  it('writes nothing to the device before the student presses Join', async () => {
    const page = await newPage();
    await page.goto(`${statics.origin}/join.html?room=${roomId}`);
    await page.waitForSelector('#join-form');
    assert.deepStrictEqual(await stored(page), { session: {}, local: [], cookie: '' });
    assert.match(await text(page, '#join-privacy'), /random session key/);
  });

  it('shows the presenter who is reconnecting, and when they are back', async () => {
    await joinBob();
    const page = await joinInPage();

    const control = await newPage();
    await control.goto(`${statics.origin}/control.html?token=${presenterToken}&room=${roomId}`);
    await control.waitForFunction(() => document.getElementById('participants')?.textContent === '2');

    dropConnection();
    await control.waitForFunction(
      () => document.getElementById('participants-reconnecting').textContent.includes('1 reconnecting'),
      null,
      { timeout: 3000 }
    );
    assert.strictEqual(await text(control, '#participants'), '1 connected');
    assert.match(await text(control, '.leaderboard__item--away .leaderboard__name'), /Alice Adams.*reconnecting/);

    await reconnected(page);
    await control.waitForFunction(
      () => document.getElementById('participants').textContent === '2' &&
        document.getElementById('participants-reconnecting').textContent === '',
      null,
      { timeout: RECONNECT_TIMEOUT }
    );
    assert.strictEqual(await control.$('.leaderboard__item--away'), null);
  });
});
