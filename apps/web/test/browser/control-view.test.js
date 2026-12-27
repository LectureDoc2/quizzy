/**
 * The control view holds the presenter token, so anything a participant can put
 * on that page must stay inert.
 *
 * The WebSocket is stubbed inside the page, which puts these tests in exactly
 * the position an attacker holds *after* defeating the server-side validation:
 * complete control over every field of every message. Nothing that arrives over
 * that channel may become executable markup.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { themeColor, startStaticServer, launchBrowser, openPage } from './harness.js';
import { pageIds, collidingMarkup, strayPictures, accessibleText } from './colliding-ids.js';

const PAYLOAD = '<img src=x onerror="__hit(\'fired\')">';

/** `control_connected` as the server sends it, for a room between questions. */
const CONNECTED = {
  type: 'control_connected',
  roomId: 'ROOM01',
  state: 'results',
  quizTitle: 'Quiz',
  totalQuestions: 2,
  currentQuestionIndex: 0,
  question: null,
  timeRemainingMs: null,
  closing: false,
  answerCount: 0,
  closesInMs: 12 * 60 * 60_000,
  participantCount: 1,
  reconnectingCount: 0,
  leaderboard: [],
  options: { recordResults: 'none', leaderboard: 'complete', showCorrectAnswers: false }
};

describe('Control view rendering (browser)', () => {
  let statics;
  let browser;

  before(async () => {
    statics = await startStaticServer();
    browser = await launchBrowser();
  });

  after(async () => {
    await browser?.close();
    await statics.close();
  });

  /**
   * Open the control page with a stubbed socket that the test drives.
   *
   * @param {object|null} [connected] Fields of `control_connected` to set or
   *   replace; null for a page the server has not let in (yet).
   */
  async function openControlPage(connected = {}) {
    const page = await openPage(browser);
    const dialogs = [];
    page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });

    await page.addInitScript(() => {
      window.__sent = [];
      window.__hits = [];
      window.__hit = (what) => window.__hits.push(what);
      class FakeWS {
        static OPEN = 1;
        constructor() {
          this.readyState = FakeWS.OPEN;
          window.__ws = this;
          setTimeout(() => this.onopen && this.onopen(), 0);
        }
        send(data) { window.__sent.push(JSON.parse(data)); }
        close() {}
      }
      window.WebSocket = FakeWS;
      window.__push = (msg) => window.__ws.onmessage({ data: JSON.stringify(msg) });
    });

    await page.goto(`${statics.origin}/control.html?token=SECRET-TOKEN-a1b2c3&room=ROOM01`);
    await page.waitForFunction(() => window.__ws && window.__sent.length > 0);

    if (connected) {
      await page.evaluate((msg) => window.__push(msg), { ...CONNECTED, ...connected });
    }

    return { page, dialogs };
  }

  it('never executes markup arriving in answers, names, scores or points', async () => {
    const { page, dialogs } = await openControlPage();

    await page.evaluate((payload) =>
      window.__push({
        type: 'question_results',
        questionIndex: 0,
        answers: [
          { participantId: 'p1', name: 'Alice', answer: payload, points: 100 },
          { participantId: 'p2', name: payload, answer: 42, points: 0 },
          { participantId: 'p3', name: 'Carol', answer: [payload], points: 0 },
          // A string index: `"x" + 1` concatenates rather than adds, which is
          // what made the multiple-choice branch exploitable.
          { participantId: 'p4', name: 'Dave', answer: ['0'], points: 0 },
          { participantId: 'p5', name: 'Eve', answer: { toString: () => 'x' }, points: '<b>9</b>' }
        ],
        leaderboard: [
          { id: 'p1', name: payload, score: 100 },
          { id: 'p2', name: 'Bob', score: '<i>50</i>' }
        ]
      }, payload),
      PAYLOAD
    );
    await page.waitForTimeout(300);

    const report = await page.evaluate(() => ({
      hits: window.__hits,
      injected: document.querySelectorAll(
        '#content img, #content svg, #content script, #content iframe'
      ).length,
      resultsHtml: document.getElementById('results-content').innerHTML,
      leaderboardHtml: document.getElementById('leaderboard-content').innerHTML,
      answers: [...document.querySelectorAll('.answer-value')].map((n) => n.textContent)
    }));

    assert.deepStrictEqual(report.hits, [], 'an injected event handler executed');
    assert.deepStrictEqual(dialogs, [], 'an injected payload opened a dialog');
    assert.strictEqual(report.injected, 0, 'a payload became a live element');
    assert.ok(!report.resultsHtml.includes('<img'), 'answer payload was parsed as markup');
    assert.ok(!report.leaderboardHtml.includes('<img'), 'name payload was parsed as markup');
    // A string is a short answer: shown as the text it is, never as markup.
    // Malformed answers are shown as placeholders rather than raw values.
    assert.deepStrictEqual(report.answers, [PAYLOAD, '42', '?', '?', '(invalid answer)']);
    assert.ok(report.resultsHtml.includes('&lt;img'), 'the short answer is escaped text');

    await page.close();
  });

  it('distinguishes ending the question or game from advancing', async () => {
    const { page } = await openControlPage();
    const danger = await themeColor(page, '--quiz-danger');
    const colors = selector => page.$eval(selector, button => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.borderTopColor];
    });
    const next = await colors('#btn-next');
    for (const selector of ['#btn-end', '#btn-end-game']) {
      const end = await colors(selector);
      assert.ok(end.includes(danger), selector + ' needs a danger cue');
      assert.notDeepStrictEqual(end, next);
    }
    await page.close();
  });

  it('keeps End Question and End Game at the right, apart from Next Question', async () => {
    const question = { type: 'short-answer', text: 'Largest planet?', acceptedAnswers: ['Jupiter'], timeLimit: 30 };
    const asking = await openControlPage({ state: 'question', question, timeRemainingMs: 20_000 });
    for (const width of [1280, 360]) {
      await asking.page.setViewportSize({ width, height: 700 });
      assert.ok(await asking.page.evaluate(() => {
        const row = document.getElementById('question-actions').getBoundingClientRect();
        return Math.round(document.getElementById('btn-end').getBoundingClientRect().right) === Math.round(row.right);
      }), `End Question at the right at ${width}px`);
    }
    await asking.page.close();

    const { page } = await openControlPage();
    for (const width of [1280, 768, 360, 320]) {
      await page.setViewportSize({ width, height: 700 });
      const layout = await page.evaluate(() => {
        const box = (id) => document.getElementById(id).getBoundingClientRect();
        const row = box('results-actions');
        const next = box('btn-next');
        const end = box('btn-end-game');
        return {
          nextAtLeft: Math.round(next.left) === Math.round(row.left),
          endAtRight: Math.round(end.right) === Math.round(row.right),
          // On one line, at least the row's column gap between them.
          apart: end.top >= next.bottom ||
            end.left - next.right >= parseFloat(getComputedStyle(document.getElementById('results-actions')).columnGap)
        };
      });
      assert.deepStrictEqual(layout, { nextAtLeft: true, endAtRight: true, apart: true }, `at ${width}px`);
    }
    await page.close();
  });

  it('says that a question is closing, and takes End Question away until the next one', async () => {
    const question = { type: 'estimation', text: 'How many?', correctAnswer: 3, timeLimit: 30 };
    const shown = (page) => page.evaluate(() => ({
      state: document.getElementById('state').textContent,
      end: document.getElementById('btn-end').offsetParent === null ? 'hidden'
        : document.getElementById('btn-end').disabled ? 'disabled' : 'enabled',
      time: document.getElementById('question-time').textContent
    }));
    const { page } = await openControlPage({ state: 'question', question, timeRemainingMs: 20_000 });
    assert.deepStrictEqual(await shown(page), {
      state: 'question', end: 'enabled', time: '(Time limit: 30 sec \u2013 Maximum remaining time: 20 sec)'
    });

    const closing = { state: 'closing', end: 'disabled', time: '(Time limit: 30 sec)' };
    await page.evaluate(() => window.__push({ type: 'question_closing', questionIndex: 0 }));
    assert.deepStrictEqual(await shown(page), closing);
    // An answer that was still on its way is counted, and changes nothing else.
    await page.evaluate(() => window.__push({ type: 'answer_count', count: 1, totalParticipants: 1 }));
    assert.deepStrictEqual(await shown(page), closing);
    assert.strictEqual(await page.$eval('#answers', (el) => el.textContent), '1 / 1');

    await page.evaluate(() => window.__push({ type: 'question_results', questionIndex: 0, answers: [], leaderboard: [] }));
    assert.deepStrictEqual(await shown(page), { state: 'results', end: 'hidden', time: '(Time limit: 30 sec)' });

    await page.evaluate((question) => window.__push({
      type: 'question_started', questionIndex: 1, question: { ...question, timeLimit: undefined }, timeRemainingMs: null
    }), question);
    assert.deepStrictEqual(await shown(page), { state: 'question', end: 'enabled', time: '(No time limit)' });
    await page.close();

    // Opened in that moment, the window learns it from the first message.
    const late = await openControlPage({ state: 'question', question, closing: true });
    assert.deepStrictEqual(await shown(late.page), closing);
    await late.page.close();
  });

  it('sends Next Question once per results screen, however often it is clicked', async () => {
    const { page } = await openControlPage({ totalQuestions: 3 });
    const sent = () => page.evaluate(() => window.__sent.filter((m) => m.type === 'next_question').length);
    await page.dblclick('#btn-next');
    assert.strictEqual(await sent(), 1);
    assert.strictEqual(await page.$eval('#btn-next', (el) => el.disabled), true);

    // A re-score can arrive before the server starts the next question.
    await page.evaluate(() => {
      window.__push({ type: 'question_results', questionIndex: 0, answers: [], leaderboard: [] });
      document.getElementById('btn-next').click();
    });
    assert.strictEqual(await sent(), 1, 'refreshed results allowed another advance');
    assert.strictEqual(await page.$eval('#btn-next', (el) => el.disabled), true);

    await page.evaluate(() => {
      window.__push({
        type: 'question_started', questionIndex: 1, question: { type: 'estimation', text: 'Next?', correctAnswer: 1 },
        timeRemainingMs: null
      });
      window.__push({ type: 'question_results', questionIndex: 1, answers: [], leaderboard: [] });
    });
    await page.click('#btn-next'); // waits until it is enabled
    assert.strictEqual(await sent(), 2);
    await page.close();
  });

  it('keeps working when the question markup uses the ids of the page', async () => {
    // Selectors below name the tag, so that they never pick one of the
    // pictures: those carry the same ids.
    const ids = pageIds('control.html', 'js/quiz-control.js');
    const markup = collidingMarkup(ids);
    const { page } = await openControlPage({
      state: 'lobby',
      currentQuestionIndex: -1,
      participantCount: 2,
      options: { recordResults: 'all', leaderboard: 'complete', showCorrectAnswers: false }
    });
    const sent = () => page.evaluate(() => window.__sent.map((m) => m.type));

    await page.click('button#btn-start');
    assert.ok((await sent()).includes('start_game'));
    await page.evaluate((markup) => window.__push({
      type: 'game_started',
      questionIndex: 0,
      question: {
        type: 'multiple-choice', text: `Pick one ${markup}`, timeLimit: 30,
        options: [`TCP ${markup}`, `UDP ${markup}`], correctIndices: [0]
      },
      timeRemainingMs: 30_000
    }), markup);
    await page.evaluate(() => window.__push({ type: 'answer_count', count: 1, totalParticipants: 2 }));
    const question = await page.evaluate(() => ({
      time: document.querySelector('span#question-time').textContent,
      options: document.querySelectorAll('div#question-options .question__option').length,
      answers: document.querySelector('span#answers').textContent,
      state: document.querySelector('span#state').textContent
    }));
    assert.deepStrictEqual(question, {
      time: '(Time limit: 30 sec – Maximum remaining time: 30 sec)',
      options: 2,
      answers: '1 / 2',
      state: 'question'
    });
    await page.click('button#btn-end');
    assert.ok((await sent()).includes('end_question'));

    const leaderboard = [{ id: 'p1', name: 'Alice Adams', score: 100 }, { id: 'p2', name: 'Bob Brown', score: 0 }];
    await page.evaluate((leaderboard) => {
      window.__push({
        type: 'question_results',
        questionIndex: 0,
        answers: [{ name: 'Alice Adams', answer: [0], points: 100 }],
        leaderboard
      });
      window.__push({
        type: 'participants_list',
        participants: leaderboard.map((p) => ({ ...p, connected: true }))
      });
    }, leaderboard);
    const results = await page.evaluate(() => ({
      answers: document.querySelectorAll('div#results-content .answer-item').length,
      leaderboard: document.querySelector('div#leaderboard-content').textContent.includes('Alice Adams'),
      participants: document.querySelectorAll('div#participants-content .participants-list__item').length
    }));
    assert.deepStrictEqual(results, { answers: 1, leaderboard: true, participants: 2 });

    // Question 2 is still to come, so ending asks first. The dialog is named
    // by its own title, not by a picture with the title's id.
    await page.click('button#btn-end-game');
    await page.waitForSelector('dialog.confirm-dialog');
    assert.strictEqual((await accessibleText(page, 'dialog.confirm-dialog')).name, 'End the quiz now?');
    await page.click('dialog button#confirm-dialog-confirm');
    assert.ok((await sent()).includes('end_game'));

    await page.evaluate((leaderboard) => window.__push({
      type: 'game_ended',
      leaderboard,
      // As the server sends them for a quiz that records everybody's answers.
      statistics: {
        roomId: 'ROOM01', quizTitle: 'Quiz', sessionName: 'Lecture', playedAt: Date.now(), totalQuestions: 1,
        questions: [], recordResults: 'all', recordsNamedResults: false, namedResults: null,
        individualResults: [
          { name: 'Alice Adams', score: 100, answers: [{ questionIndex: 0, answer: [0], points: 100 }] },
          { name: 'Bob Brown', score: 0, answers: [] }
        ],
        droppedIndividualResults: 0
      }
    }), leaderboard);
    assert.strictEqual(await page.evaluate(() => document.querySelector('div#export-panel').hidden), false);
    await page.click('button#btn-download');
    assert.strictEqual(await page.textContent('div#export-status'), 'Downloaded quiz-results-ROOM01.csv');
    assert.deepStrictEqual(await page.evaluate(strayPictures, ids), [], 'no picture outside the question');
    await page.close();
  });

  it('takes away only its own Accept buttons once the quiz moves on, not markup with their class', async () => {
    const { page } = await openControlPage();
    await page.evaluate(() => {
      window.__push({
        type: 'game_started',
        questionIndex: 0,
        question: {
          type: 'short-answer',
          text: 'Same name? <span class="answer-group__toggle">Overloading or overriding</span>',
          acceptedAnswers: ['Overloading']
        },
        timeRemainingMs: null
      });
      window.__push({
        type: 'question_results',
        questionIndex: 0,
        answers: [{ participantId: 'p1', name: 'Alice', answer: 'Overload', points: 0 }],
        leaderboard: []
      });
    });
    const toggles = () => page.evaluate(() => ({
      own: document.querySelectorAll('div#results-content .answer-group__toggle').length,
      markup: document.querySelector('div#question-text .answer-group__toggle')?.textContent ?? null
    }));
    assert.deepStrictEqual(await toggles(), { own: 1, markup: 'Overloading or overriding' });

    // As the server sends it for a quiz that records nothing.
    await page.evaluate(() => window.__push({
      type: 'game_ended',
      leaderboard: [],
      statistics: {
        roomId: 'ROOM01', quizTitle: 'Quiz', sessionName: 'Lecture', playedAt: Date.now(), totalQuestions: 2,
        questions: [], recordResults: 'none', recordsNamedResults: false, namedResults: null,
        individualResults: null, droppedIndividualResults: 0
      }
    }));
    assert.deepStrictEqual(await toggles(), { own: 0, markup: 'Overloading or overriding' },
      'the question stays on screen as the lecturer wrote it');
    await page.close();
  });

  describe('the time limit', () => {
    const QUESTION = { type: 'estimation', text: 'How many?', correctAnswer: 3, timeLimit: 30 };
    const heading = (page) => page.evaluate(() =>
      document.querySelector('#question-panel h3').textContent.replace(/\s+/g, ' ').trim());

    it('shows the limit and counts down the time left while the question is open', async () => {
      // Reopened during the question: the server says what is left.
      const { page } = await openControlPage({ state: 'question', question: QUESTION, timeRemainingMs: 12_000 });
      assert.strictEqual(
        await heading(page),
        'Current Question (Time limit: 30 sec \u2013 Maximum remaining time: 12 sec)'
      );
      await page.waitForFunction(() =>
        document.getElementById('question-time').textContent.includes('remaining time: 11 sec'));

      await page.evaluate(() => window.__push({ type: 'question_results', questionIndex: 0, answers: [], leaderboard: [] }));
      assert.strictEqual(await heading(page), 'Current Question (Time limit: 30 sec)');

      await page.evaluate((question) => window.__push({
        type: 'question_started', questionIndex: 1, question: { ...question, timeLimit: undefined }, timeRemainingMs: null
      }), QUESTION);
      assert.strictEqual(await heading(page), 'Current Question (No time limit)');
      await page.close();
    });

    it('stops at zero', async () => {
      const { page } = await openControlPage({ state: 'question', question: QUESTION, timeRemainingMs: 300 });
      await page.waitForFunction(() =>
        document.getElementById('question-time').textContent.includes('remaining time: 0 sec'));
      await page.waitForTimeout(600);
      assert.strictEqual(
        await heading(page),
        'Current Question (Time limit: 30 sec \u2013 Maximum remaining time: 0 sec)'
      );
      await page.close();
    });
  });

  it('shows how long until the room closes, rounded down', async () => {
    const { page } = await openControlPage({ closesInMs: (11 * 60 + 58) * 60_000 + 59_000 });
    const lifetime = () => page.evaluate(() => document.getElementById('room-lifetime').textContent);
    assert.strictEqual(await lifetime(), '(Lifetime left: 11 h 58 min)');
    await page.evaluate((msg) => window.__push(msg), { ...CONNECTED, closesInMs: 59_000 });
    assert.strictEqual(await lifetime(), '(Lifetime left: 0 h 0 min)');
    await page.close();
  });

  it('says the leaderboard waits for scores once somebody has joined', async () => {
    const { page } = await openControlPage({ state: 'lobby', currentQuestionIndex: -1, participantCount: 0 });
    const empty = () => page.textContent('#leaderboard-content');
    assert.strictEqual(await empty(), 'No participants yet');
    await page.evaluate(() => window.__push({
      type: 'participant_joined', participantId: 'p1', name: 'Alice', count: 1, reconnecting: 0
    }));
    assert.strictEqual(await empty(), 'No scores yet');
    await page.close();
  });

  it('takes the last question\'s results away when the next one starts', async () => {
    const { page } = await openControlPage({ state: 'question' });
    const results = () => page.evaluate(() => ({
      hidden: document.getElementById('results-panel').hidden,
      answers: document.querySelectorAll('#results-content .answer-item').length
    }));
    await page.evaluate(() => window.__push({
      type: 'question_results',
      questionIndex: 0,
      answers: [{ participantId: 'p1', name: 'Alice', answer: 2, points: 100 }],
      leaderboard: []
    }));
    assert.deepStrictEqual(await results(), { hidden: false, answers: 1 });
    await page.evaluate(() => window.__push({
      type: 'question_started', questionIndex: 1, question: { type: 'estimation', text: 'Next?', correctAnswer: 1 },
      timeRemainingMs: null
    }));
    assert.deepStrictEqual(await results(), { hidden: true, answers: 0 }, 'the results of question 1 stayed under question 2');
    await page.close();
  });

  it('counts the answers of a new question from zero', async () => {
    const { page } = await openControlPage({ state: 'question', participantCount: 3, answerCount: 2 });
    const answers = () => page.evaluate(() => document.getElementById('answers').textContent);
    assert.strictEqual(await answers(), '2 / 3', 'a reopened window shows the answers so far');
    await page.evaluate(() => window.__push({ type: 'answer_count', count: 3, totalParticipants: 3 }));
    await page.evaluate(() => window.__push({ type: 'question_results', questionIndex: 0, answers: [], leaderboard: [] }));
    await page.evaluate(() => window.__push({
      type: 'question_started', questionIndex: 1, question: { type: 'estimation', text: 'Next?', correctAnswer: 1 },
      timeRemainingMs: null
    }));
    assert.strictEqual(await answers(), '0 / 3', 'the last question\'s count must not linger');
    await page.close();
  });

  it('escapes the quiz title rather than parsing it', async () => {
    const { page } = await openControlPage();
    const title = await page.evaluate(() => ({
      text: document.getElementById('quiz-title').textContent,
      html: document.getElementById('quiz-title').innerHTML
    }));
    // Set from a fixed skeleton via textContent, so markup stays visible as text.
    await page.evaluate((msg) => window.__push(msg), {
      ...CONNECTED,
      state: 'lobby',
      quizTitle: '<img src=x onerror="__hit(\'title\')">Quiz',
      totalQuestions: 1, currentQuestionIndex: -1, participantCount: 0
    });
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => ({
      html: document.getElementById('quiz-title').innerHTML,
      hits: window.__hits
    }));
    assert.ok(after.html.includes('&lt;img'), 'title was not escaped');
    assert.deepStrictEqual(after.hits, []);
    assert.ok(typeof title.text === 'string');
    await page.close();
  });

  it('renders the answer options with the correct ones marked', async () => {
    const { page } = await openControlPage();
    await page.evaluate(() =>
      window.__push({
        type: 'game_started',
        questionIndex: 0,
        timeRemainingMs: null,
        question: {
          type: 'multiple-choice',
          text: 'Which are <b>connection-oriented</b>?',
          options: ['TCP', 'UDP', 'SCTP'],
          correctIndices: [0, 2]
        }
      })
    );
    await page.waitForTimeout(200);

    const view = await page.evaluate(() => ({
      bold: !!document.querySelector('#question-text b'),
      options: [...document.querySelectorAll('.question__option')].map((n) => ({
        text: n.querySelector('.question__option-text').textContent.trim(),
        correct: n.classList.contains('question__option--correct')
      }))
    }));

    assert.ok(view.bold, 'lecturer HTML in the question was not rendered');
    assert.deepStrictEqual(view.options.map((o) => o.text), ['TCP', 'UDP', 'SCTP']);
    assert.deepStrictEqual(view.options.map((o) => o.correct), [true, false, true]);
    await page.close();
  });

  it('marks each multiple-choice answer\'s options as right, wrong or missed', async () => {
    const { page } = await openControlPage();
    const question = (correctIndices) => ({
      type: 'multiple-choice', text: 'Which?', options: ['A', '<svg role="img" aria-label="B"></svg>', 'C'], correctIndices
    });
    const marks = () => page.evaluate(() => [...document.querySelectorAll('.answer-value')].map((value) => ({
      text: value.textContent,
      marks: [...value.querySelectorAll('.answer-option')].map((m) => {
        const style = getComputedStyle(m);
        return `${m.className.replace('answer-option answer-option--', '')}:${style.textDecorationLine}:${m.title}`;
      })
    })));
    await page.evaluate((q) => {
      window.__push({ type: 'game_started', questionIndex: 0, question: q, timeRemainingMs: null });
      window.__push({
        type: 'question_results',
        questionIndex: 0,
        answers: [
          { participantId: 'p1', name: 'Alice', answer: [0, 2], points: 100 },
          { participantId: 'p2', name: 'Bob', answer: [1, 2], points: 0 },
          { participantId: 'p3', name: 'Carol', answer: [], points: 0 }
        ],
        leaderboard: []
      });
    }, question([0, 2]));
    assert.deepStrictEqual(await marks(), [
      {
        text: 'Opt 1 (chosen, correct)Opt 3 (chosen, correct)',
        marks: ['right:none:chosen, correct', 'right:none:chosen, correct']
      },
      {
        text: 'Opt 1 (missed)Opt 2 (chosen, wrong)Opt 3 (chosen, correct)',
        marks: ['missed:none:missed', 'wrong:line-through:chosen, wrong', 'right:none:chosen, correct']
      },
      { text: 'Opt 1 (missed)Opt 3 (missed)', marks: ['missed:none:missed', 'missed:none:missed'] }
    ]);

    // Nothing to choose, and nothing chosen: the right answer.
    await page.evaluate((q) => {
      window.__push({ type: 'question_started', questionIndex: 1, question: q, timeRemainingMs: null });
      window.__push({
        type: 'question_results',
        questionIndex: 1,
        answers: [{ participantId: 'p1', name: 'Alice', answer: [], points: 100 }],
        leaderboard: []
      });
    }, question([]));
    assert.deepStrictEqual(await marks(), [{ text: 'none', marks: [] }]);
    await page.close();
  });

  it('shows an ordering question\'s correct order, and each answer as its items', async () => {
    const { page, dialogs } = await openControlPage();
    await page.evaluate((payload) => {
      window.__push({
        type: 'game_started',
        questionIndex: 0,
        timeRemainingMs: null,
        question: {
          type: 'ordering',
          text: 'Order by value range',
          options: ['<code>byte</code>', '<code>short</code>', '<code>int</code>']
        }
      });
      window.__push({
        type: 'question_results',
        questionIndex: 0,
        answers: [
          { participantId: 'p1', name: 'Alice', answer: [0, 1, 2], points: 100 },
          { participantId: 'p2', name: 'Bob', answer: [2, 0, 1], points: 0 },
          // Malformed, as only a subverted server could send it.
          { participantId: 'p3', name: 'Carol', answer: [payload, '1', 7], points: 0 }
        ],
        leaderboard: []
      });
    }, PAYLOAD);
    await page.waitForTimeout(200);

    const view = await page.evaluate(() => ({
      hits: window.__hits,
      label: document.querySelector('.question__correct-answer').textContent,
      order: [...document.querySelectorAll('.question__option')].map((n) => ({
        text: n.textContent.trim(),
        code: !!n.querySelector('code')
      })),
      answers: [...document.querySelectorAll('.answer-value')].map((n) => n.textContent),
      injected: document.querySelectorAll('#results-content img').length
    }));

    assert.strictEqual(view.label, 'Correct order:');
    assert.deepStrictEqual(view.order, [
      { text: 'byte', code: true },
      { text: 'short', code: true },
      { text: 'int', code: true }
    ]);
    assert.deepStrictEqual(view.answers, ['byte → short → int', 'int → byte → short', '? → ? → ?']);
    assert.deepStrictEqual(view.hits, []);
    assert.deepStrictEqual(dialogs, []);
    assert.strictEqual(view.injected, 0);
    await page.close();
  });

  it('shows the accepted answers, and groups short answers by spelling', async () => {
    const { page, dialogs } = await openControlPage();
    await page.evaluate((payload) => {
      window.__push({
        type: 'game_started',
        questionIndex: 0,
        timeRemainingMs: null,
        question: {
          type: 'short-answer',
          text: 'Same name, different parameter lists?',
          acceptedAnswers: ['Overloading [of Methods]', '<b>Überladen</b>']
        }
      });
      window.__push({
        type: 'question_results',
        questionIndex: 0,
        answers: [
          { participantId: 'p1', name: 'Alice', answer: 'Overloading', points: 100 },
          { participantId: 'p2', name: 'Bob', answer: 'overloading', points: 100 },
          { participantId: 'p3', name: 'Carol', answer: 'Overloading', points: 100 },
          { participantId: 'p4', name: 'Dave', answer: 'Overriding', points: 0 },
          { participantId: 'p5', name: 'Erin', answer: 'overriding', points: 0 },
          { participantId: 'p6', name: 'Frank', answer: payload, points: 0 }
        ],
        leaderboard: []
      });
    }, PAYLOAD);
    await page.waitForTimeout(200);

    const view = await page.evaluate(() => ({
      hits: window.__hits,
      accepted: document.querySelector('.question__correct-answer').textContent,
      acceptedMarkup: !!document.querySelector('.question__correct-answer b'),
      groups: [...document.querySelectorAll('.answer-group')].map((n) => ({
        count: n.querySelector('.answer-group__count').textContent,
        text: n.querySelector('.answer-group__text').textContent,
        correct: n.classList.contains('answer-group--correct')
      })),
      injected: document.querySelectorAll('#results-content img').length,
      perParticipant: document.querySelectorAll('.answer-item').length
    }));

    assert.strictEqual(view.accepted, 'Accepted: Overloading [of Methods] · <b>Überladen</b>');
    assert.ok(!view.acceptedMarkup, 'accepted answers are plain text, not markup');
    assert.deepStrictEqual(view.groups, [
      { count: '3×', text: 'Overloading', correct: true },
      { count: '2×', text: 'Overriding', correct: false },
      { count: '1×', text: PAYLOAD, correct: false }
    ]);
    assert.strictEqual(view.perParticipant, 6, 'the per-participant list stays below the groups');
    assert.deepStrictEqual(view.hits, [], 'an injected event handler executed');
    assert.deepStrictEqual(dialogs, []);
    assert.strictEqual(view.injected, 0, 'a payload became a live element');
    await page.close();
  });

  it('groups short answers with the spaces around the listed symbols ignored', async () => {
    const { page } = await openControlPage();
    await page.evaluate(() => {
      window.__push({
        type: 'game_started',
        questionIndex: 0,
        timeRemainingMs: null,
        question: { type: 'short-answer', text: 'Child combinator?', acceptedAnswers: ['div > span'] }
      });
      window.__push({
        type: 'question_results',
        questionIndex: 0,
        match: 'exact',
        ignoreSpacesAround: '>',
        answers: [
          { participantId: 'p1', name: 'Alice', answer: 'div>span', points: 100 },
          { participantId: 'p2', name: 'Bob', answer: 'div > span', points: 100 },
          { participantId: 'p3', name: 'Carol', answer: 'div>span', points: 100 },
          { participantId: 'p4', name: 'Dave', answer: 'div span', points: 0 }
        ],
        leaderboard: []
      });
    });
    await page.waitForTimeout(200);

    const groups = await page.evaluate(() => [...document.querySelectorAll('.answer-group')].map((n) =>
      `${n.querySelector('.answer-group__count').textContent} ${n.querySelector('.answer-group__text').textContent}`));
    assert.deepStrictEqual(groups, ['3× div>span', '1× div span']);
    await page.close();
  });

  it('lets the presenter accept a wrong group, and take that back, until the quiz moves on', async () => {
    const { page } = await openControlPage();
    const results = (acceptedByPresenter) => ({
      type: 'question_results',
      questionIndex: 0,
      answers: [
        { participantId: 'p1', name: 'Alice', answer: 'Overloading', points: 100 },
        { participantId: 'p2', name: 'Bob', answer: 'Overload', points: acceptedByPresenter ? 100 : 0,
          ...(acceptedByPresenter ? { acceptedByPresenter: true } : {}) },
        { participantId: 'p3', name: 'Carol', answer: 'Overriding', points: 0 }
      ],
      leaderboard: []
    });
    const groups = () => page.evaluate(() =>
      [...document.querySelectorAll('.answer-group')].map((n) => ({
        text: n.querySelector('.answer-group__text').textContent,
        correct: n.classList.contains('answer-group--correct'),
        note: n.querySelector('.answer-group__note')?.textContent ?? null,
        button: n.querySelector('.answer-group__toggle')?.textContent ?? null
      })));
    const clickOn = (text) => page.evaluate((text) => {
      const group = [...document.querySelectorAll('.answer-group')]
        .find((n) => n.querySelector('.answer-group__text').textContent === text);
      group.querySelector('.answer-group__toggle').click();
      return group.querySelector('.answer-group__toggle').disabled;
    }, text);

    await page.evaluate((msg) => {
      window.__push({
        type: 'game_started',
        questionIndex: 0,
        timeRemainingMs: null,
        question: { type: 'short-answer', text: 'Same name?', acceptedAnswers: ['Overloading'] }
      });
      window.__push(msg);
    }, results(false));
    assert.deepStrictEqual(await groups(), [
      { text: 'Overload', correct: false, note: null, button: 'Accept' },
      { text: 'Overloading', correct: true, note: null, button: null },
      { text: 'Overriding', correct: false, note: null, button: 'Accept' }
    ]);

    // Nothing changes on screen until the server has re-scored.
    assert.strictEqual(await clickOn('Overload'), true, 'the button waits for the server');
    assert.deepStrictEqual(await page.evaluate(() => window.__sent.at(-1)),
      { type: 'accept_answer', questionIndex: 0, answer: 'Overload', accepted: true });

    await page.evaluate((msg) => window.__push(msg), results(true));
    assert.deepStrictEqual((await groups())[0],
      { text: 'Overload', correct: true, note: 'accepted by you', button: 'Undo' });

    await clickOn('Overload');
    assert.deepStrictEqual(await page.evaluate(() => window.__sent.at(-1)),
      { type: 'accept_answer', questionIndex: 0, answer: 'Overload', accepted: false });

    await page.evaluate(() => window.__push({
      type: 'question_started',
      questionIndex: 1,
      timeRemainingMs: null,
      question: { type: 'short-answer', text: 'Next?', acceptedAnswers: ['x'] }
    }));
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.answer-group__toggle').length), 0,
      'the last results can no longer be re-scored');
    await page.close();
  });
  describe('errors', () => {
    const banner = (page) => page.evaluate(() => {
      const error = document.getElementById('control-error');
      return error.hidden ? null : error.textContent;
    });
    const content = (page) => page.evaluate(() => document.getElementById('content').textContent.trim());

    it('says why the server refused the window, and that the connection is gone once it closes', async () => {
      const { page } = await openControlPage(null);
      await page.evaluate(() => window.__push({ type: 'error', message: 'This session is not available.' }));
      assert.strictEqual(await banner(page), 'This session is not available.');
      assert.strictEqual(await content(page), '');

      await page.evaluate(() => window.__ws.onclose());
      assert.strictEqual(await banner(page), 'This session is not available.', 'the reason stays');
      assert.strictEqual(await content(page), 'Connection lost. Please refresh to reconnect.');
      await page.close();
    });

    it('shows an error above the view, which stays, until the quiz moves on', async () => {
      const { page } = await openControlPage();
      await page.evaluate(() => window.__push({ type: 'error', message: 'Could not do that.' }));
      assert.strictEqual(await banner(page), 'Could not do that.');
      assert.ok(await page.$('#leaderboard-content'), 'the view went');

      await page.evaluate(() => window.__push({
        type: 'question_started', questionIndex: 1, timeRemainingMs: null,
        question: { type: 'estimation', text: 'Next?', correctAnswer: 1 }
      }));
      assert.strictEqual(await banner(page), null);
      await page.close();
    });

    it('takes the view away once the connection is lost, and stops updating it', async () => {
      const { page } = await openControlPage({
        state: 'question',
        question: { type: 'estimation', text: 'How many?', correctAnswer: 3, timeLimit: 30 },
        timeRemainingMs: 20_000
      });
      const thrown = [];
      page.on('pageerror', (error) => thrown.push(error.message));

      await page.evaluate(() => window.__ws.onclose());
      assert.strictEqual(await page.$('#leaderboard-content'), null);
      assert.strictEqual(await content(page), 'Connection lost. Please refresh to reconnect.');
      // The countdown ticks every 250 ms; a tick would find no view to update.
      await page.waitForTimeout(600);
      assert.deepStrictEqual(thrown, []);
      await page.close();
    });
  });

  describe('ending the quiz', () => {
    const dialogState = (page) => page.evaluate(() => {
      const dialog = document.querySelector('dialog.confirm-dialog');
      if (!dialog) return null;
      return {
        open: dialog.open,
        modal: dialog.matches(':modal'),
        title: dialog.querySelector('.confirm-dialog__title').textContent,
        text: dialog.querySelector('.confirm-dialog__text').textContent,
        buttons: [...dialog.querySelectorAll('button')].map((b) => b.textContent),
        focused: document.activeElement?.textContent ?? null
      };
    });
    const sentEndGame = (page) => page.evaluate(() => window.__sent.filter((m) => m.type === 'end_game').length);

    it('asks before ending a quiz that has questions left, and ends it only on a yes', async () => {
      // On the results of question 1 of 3.
      const { page } = await openControlPage({ totalQuestions: 3 });
      await page.click('#btn-end-game');
      assert.deepStrictEqual(await dialogState(page), {
        open: true,
        modal: true,
        title: 'End the quiz now?',
        text: 'Questions 2 to 3 have not been played yet. Ending the quiz cannot be undone.',
        buttons: ['Continue quiz', 'End quiz'],
        // A stray Enter must not end the quiz.
        focused: 'Continue quiz'
      });
      assert.strictEqual(await sentEndGame(page), 0, 'nothing is sent while the question is open');

      await page.click('#confirm-dialog-cancel');
      assert.strictEqual(await dialogState(page), null, 'the dialog is gone');
      assert.strictEqual(await sentEndGame(page), 0, '"Continue quiz" ends nothing');

      // Escape is a no as well.
      await page.click('#btn-end-game');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('dialog.confirm-dialog'));
      assert.strictEqual(await sentEndGame(page), 0);

      await page.click('#btn-end-game');
      await page.click('#confirm-dialog-confirm');
      assert.strictEqual(await dialogState(page), null);
      assert.strictEqual(await sentEndGame(page), 1);
    });

    it('names the one question that is left', async () => {
      const { page } = await openControlPage(); // question 1 of 2
      await page.click('#btn-end-game');
      assert.strictEqual((await dialogState(page)).text,
        'Question 2 has not been played yet. Ending the quiz cannot be undone.');
    });

    it('does not ask after the last question', async () => {
      const { page } = await openControlPage({ currentQuestionIndex: 1 }); // question 2 of 2
      await page.click('#btn-end-game');
      assert.strictEqual(await dialogState(page), null, 'no dialog');
      assert.strictEqual(await sentEndGame(page), 1);
    });
  });

  describe('the options of a quiz', () => {
    const optionLines = (page) => page.evaluate(() => {
      const list = document.getElementById('quiz-options');
      return list.hidden ? null : [...list.querySelectorAll('li')].map((li) => li.textContent);
    });

    it('says nothing for a quiz that sets none, and shows no participant list', async () => {
      const { page } = await openControlPage();
      assert.strictEqual(await optionLines(page), null);
      await page.evaluate(() => window.__push({
        type: 'participants_list',
        participants: [{ id: 'p1', name: 'Alice', score: 0, connected: true }]
      }));
      assert.strictEqual(
        await page.evaluate(() => document.getElementById('participants-panel').hidden), true);
    });

    it('says what participants will not see and what is recorded', async () => {
      const { page } = await openControlPage({
        options: { recordResults: 'all', leaderboard: 'rank-only', showCorrectAnswers: true }
      });
      const lines = await optionLines(page);
      assert.strictEqual(lines.length, 3);
      assert.match(lines[0], /^Graded: every participant's name and answers are recorded/);
      assert.match(lines[1], /do not see the leaderboard, only their own score and rank/);
      assert.match(lines[2], /shown the correct answer after each question/);

      const none = await openControlPage({ options: { recordResults: 'named', leaderboard: 'none', showCorrectAnswers: false } });
      const noneLines = await optionLines(none.page);
      assert.strictEqual(noneLines.length, 2);
      assert.match(noneLines[0], /can agree to have their name and final score/);
      assert.match(noneLines[1], /only their own score\.$/);
    });
  });

  describe('the participants of a graded quiz', () => {
    const GRADED = { options: { recordResults: 'all', leaderboard: 'complete', showCorrectAnswers: false } };
    const PARTICIPANTS = [
      { id: 'p2', name: 'Bob Brown', score: 0, connected: false },
      { id: 'p1', name: 'Alice Adams', score: 100, connected: true },
      { id: 'p3', name: 'Carol Clark', score: 100, connected: false, left: true },
      { id: 'p4', name: 'Dave Dunn', score: 0, connected: false, left: true, removed: true },
      { id: 'p5', name: PAYLOAD, score: 0, connected: true }
    ];
    const rows = (page) => page.evaluate(() =>
      [...document.querySelectorAll('.participants-list__item')].map((item) => ({
        name: item.querySelector('.participants-list__name').textContent,
        state: item.querySelector('.participants-list__state').textContent,
        score: item.querySelector('.participants-list__score').textContent,
        remove: !!item.querySelector('.participants-list__remove')
      })));

    it('lists everybody with a record, by name, and never parses a name as markup', async () => {
      const { page, dialogs } = await openControlPage(GRADED);
      await page.evaluate((participants) => window.__push({ type: 'participants_list', participants }), PARTICIPANTS);
      assert.deepStrictEqual(await rows(page), [
        { name: PAYLOAD, state: 'connected', score: '0', remove: true },
        { name: 'Alice Adams', state: 'connected', score: '100', remove: true },
        { name: 'Bob Brown', state: 'reconnecting', score: '0', remove: true },
        { name: 'Carol Clark', state: 'left', score: '100', remove: true },
        // Already removed: nothing left to do.
        { name: 'Dave Dunn', state: 'removed', score: '0', remove: false }
      ]);
      assert.deepStrictEqual(await page.evaluate(() => window.__hits), []);
      assert.deepStrictEqual(dialogs, []);
      // Each "Remove" says whom it removes, for a screen reader.
      assert.deepStrictEqual(
        await page.$$eval('.participants-list__remove', (buttons) => buttons.map((b) => b.getAttribute('aria-label'))),
        [`Remove ${PAYLOAD}`, 'Remove Alice Adams', 'Remove Bob Brown', 'Remove Carol Clark']);
      // Somebody who left for good is not "reconnecting".
      assert.strictEqual(
        await page.evaluate(() => document.getElementById('participants-reconnecting').textContent),
        ' \u00b7 1 reconnecting');
    });

    it('removes a participant only after asking, and says what happens to their answers', async () => {
      const { page } = await openControlPage(GRADED);
      await page.evaluate((participants) => window.__push({ type: 'participants_list', participants }), PARTICIPANTS);
      const clickRemove = (name) => page.evaluate((name) => {
        [...document.querySelectorAll('.participants-list__item')]
          .find((item) => item.querySelector('.participants-list__name').textContent === name)
          .querySelector('.participants-list__remove').click();
      }, name);
      const kicks = () => page.evaluate(() => window.__sent.filter((m) => m.type === 'kick_participant'));

      await clickRemove('Carol Clark');
      const dialog = await page.evaluate(() => ({
        title: document.querySelector('.confirm-dialog__title').textContent,
        text: document.querySelector('.confirm-dialog__text').textContent
      }));
      assert.strictEqual(dialog.title, 'Remove Carol Clark?');
      assert.match(dialog.text, /name becomes free/);
      assert.match(dialog.text, /stay in the results file, marked as removed/);
      await page.click('#confirm-dialog-cancel');
      assert.deepStrictEqual(await kicks(), []);

      await clickRemove('Carol Clark');
      await page.click('#confirm-dialog-confirm');
      assert.deepStrictEqual(await kicks(), [{ type: 'kick_participant', participantId: 'p3' }]);
      // And the list is asked for again, to show what the server made of it.
      await page.waitForFunction(() => window.__sent.filter((m) => m.type === 'get_participants').length >= 2);
    });

    it('offers no removal once the quiz has ended', async () => {
      const { page } = await openControlPage({ ...GRADED, state: 'ended' });
      await page.evaluate((participants) => window.__push({ type: 'participants_list', participants }), PARTICIPANTS);
      assert.ok((await rows(page)).every((row) => !row.remove));
    });
  });
});
