/**
 * A student-driven exam, end to end: the join page and the control view in a
 * browser, against a real server. What the server guarantees is checked in
 * apps/server/test/exam.test.js; this is about what people see and press.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createQuizServer } from '@quizzy/server/server.js';
import {
  startStaticServer, launchBrowser, openPage, setClockOff, sleepPhone, tokenFor, connectSocket
} from './harness.js';
import { loopbackHost, originFor } from '@quizzy/server/test/loopback.js';
import { pageIds, collidingMarkup, strayPictures } from './colliding-ids.js';

const MINUTE = 60_000;

const QUESTIONS = [
  { type: 'multiple-choice', text: 'Pick TCP', options: ['TCP', 'UDP', 'IP'], correctIndices: [0], randomOrder: true, number: 1 },
  { type: 'short-answer', text: 'What is it?', acceptedAnswers: ['Overloading'], number: 2, after: 1 },
  { type: 'ordering', text: 'Sort them', options: ['one', 'two', 'three'], number: 3, after: 2 },
  { type: 'estimation', text: 'Bits in an IPv4 address?', correctAnswer: 32, bands: [{ within: 10, points: 100 }], number: 4, after: 3 }
];
const QUIZ = { title: 'Networks Exam', mode: 'exam', examMinutes: 60, showCorrectAnswers: true, questions: QUESTIONS };

describe('Student-driven exam (browser, full stack)', () => {
  let quizServer;
  let backendPort;
  let statics;
  let browser;
  let counter = 0;
  const sockets = [];
  const pages = [];

  before(async () => {
    quizServer = createQuizServer({ heartbeatIntervalMs: 60_000, examProgressMs: 20 });
    backendPort = await quizServer.listen(0, loopbackHost());
    statics = await startStaticServer(backendPort);
    browser = await launchBrowser();
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    await browser?.close();
    await statics.close();
    await quizServer.close();
  });

  beforeEach(async () => {
    for (const page of pages.splice(0)) await page.close();
    for (const id of [...quizServer.roomManager.rooms.keys()]) quizServer.roomManager.removeRoom(id);
  });

  async function newPage(options = {}) {
    const page = await openPage(browser, options);
    page.setDefaultTimeout(8000);
    page.errors = [];
    page.on('pageerror', (error) => page.errors.push(String(error)));
    // Whatever a student's page is sent, for looking through afterwards.
    page.frames_ = [];
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => page.frames_.push(String(payload))));
    pages.push(page);
    return page;
  }

  /** The room, the control view, and whoever joins. */
  async function open(quiz = QUIZ) {
    const token = tokenFor(`exam-${counter++}`, quiz);
    const deck = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
    sockets.push(deck);
    await deck.opened;
    deck.sendJson({ type: 'create_room', presenterToken: token, quiz });
    const { roomId } = await deck.take('room_created', 15_000);
    const control = await newPage();
    await control.goto(`${statics.origin}/control.html?room=${roomId}&token=${token}`);
    await control.waitForSelector('#exam-panel [data-part="state"]:not(:empty)');
    const room = () => quizServer.roomManager.getRoom(roomId);
    return {
      roomId, token, control, room,
      idOf: (name) => room().participantIdFor(name),
      laneOf: (name) => room().exam.lanes.get(room().participantIdFor(name)),
      socketOf: (name) => [...room().participants].find(([, p]) => p.name === name)[0],
      async join(name, { clockOffset, ...options } = {}) {
        const page = await newPage(options);
        if (clockOffset !== undefined) await setClockOff(page, clockOffset);
        await page.goto(`${statics.origin}/join.html?room=${roomId}`);
        await page.waitForSelector('#join-form');
        await page.fill('#name', name);
        await page.click('#join-btn');
        await page.waitForFunction(() => !document.getElementById('join-form'));
        return page;
      },
      async start() {
        await press(control, '[data-part="start"]');
        await confirm(control);
      },
      pass(minutes) {
        room().exam.startedAt -= minutes * MINUTE;
        room().scheduleExamTimer();
      }
    };
  }

  const press = async (page, selector) => page.click(`${selector}:not(:disabled)`);
  const confirm = (page) => page.click('dialog[open] #confirm-dialog-confirm');
  const text = (page, selector) => page.locator(selector).first().textContent();
  const says = async (page, selector, wanted) => {
    const found = page.locator(selector).filter({ hasText: wanted }).first();
    await found.waitFor({ state: 'attached', timeout: 5000 }).catch(async () => assert.fail(
      `${selector} says ${JSON.stringify(await page.locator(selector).allTextContents())}, not "${wanted}"`));
  };
  const onQuestion = (page, n, total = 4) => says(page, '#exam-position', `Question ${n} of ${total}`);
  const saved = (page) => says(page, '#exam-saved', 'Answer saved');
  const row = (name) => `.participants-list__item:has-text("${name}")`;

  /** Alice's right answers to all questions, up to the end of her exam. */
  async function answerAll(page) {
    await onQuestion(page, 1);
    await page.click('.option:text-is("TCP")');
    await saved(page);
    await press(page, '#exam-next');
    await onQuestion(page, 2);
    await page.fill('#answer', 'overloading');
    await saved(page);
    await press(page, '#exam-next');
    await onQuestion(page, 3);
    await order(page, ['one', 'two', 'three']);
    await saved(page);
    await press(page, '#exam-next');
    await onQuestion(page, 4);
    await page.fill('#answer', '32');
    await saved(page);
    await press(page, '#exam-end');
    await confirm(page);
  }

  async function order(page, wanted) {
    const items = page.locator('#ordering > li');
    for (let i = 0; i < wanted.length; i++) {
      for (;;) {
        const now = (await items.allTextContents()).map((s) => s.trim());
        const at = now.indexOf(wanted[i]);
        if (at === i) break;
        await items.nth(at).locator('.ordering__move--up').click();
      }
    }
    // Shown in the right order by chance is no answer; move one there and back.
    await items.nth(0).locator('.ordering__move--down').click();
    await items.nth(1).locator('.ordering__move--up').click();
  }

  it('runs from the join form to the results of everybody', async () => {
    const exam = await open();
    const { control } = exam;
    assert.match(await text(control, '#quiz-options'), /Student-driven exam/);
    assert.strictEqual(await control.isDisabled('[data-part="start"]'), true, 'nobody to start it for');
    assert.strictEqual(await control.isVisible('#leaderboard-panel'), false);
    assert.strictEqual(await control.isVisible('#quiz-panel'), false);

    const form = await newPage();
    await form.goto(`${statics.origin}/join.html?room=${exam.roomId}`);
    await form.waitForSelector('#join-form');
    assert.match(await text(form, '#graded-notice'), /This is an exam\. Your name/);
    assert.match(await text(form, '#room-state'), /takes 60 minutes/);
    assert.strictEqual(await text(form, '#page-title'), 'Join exam');

    const alice = await exam.join('Alice Adams');
    assert.match(await text(alice, '.exam-rules'), /You have 60 minutes.*cannot come back.*end the exam early.*correct answers appear here once everybody/s);
    const bob = await exam.join('Bob Brown');
    await says(control, row('Alice Adams'), 'joined');
    await exam.start();

    await answerAll(alice);
    await says(alice, '.exam-lead', 'You have ended your exam.');
    assert.match(await text(alice, '#content'), /once everybody has finished/);
    await says(control, row('Alice Adams'), 'finished');
    await says(control, row('Bob Brown'), 'question 1 of 4');
    await says(control, '[data-part="counts"]', '1 working · 1 finished');

    // Nothing about right or wrong has reached either page yet.
    for (const page of [alice, bob]) {
      const received = page.frames_.join('\n').replaceAll('"showCorrectAnswers"', '');
      assert.doesNotMatch(received, /correct|expected|score|points|Overloading|"after"|"number"/);
    }

    // Bob goes on without an answer, and then has had enough.
    await press(bob, '#exam-next');
    assert.match(await text(bob, 'dialog'), /You have not answered this question/);
    await bob.click('#confirm-dialog-cancel');
    await onQuestion(bob, 1);
    await press(bob, '#exam-next');
    await confirm(bob);
    await onQuestion(bob, 2);
    await press(bob, '#exam-end');
    assert.match(await text(bob, 'dialog'), /2 more questions you have not seen.*not answered this question.*for good/s);
    await bob.click('#confirm-dialog-cancel');
    await onQuestion(bob, 2);
    await press(bob, '#exam-end');
    await confirm(bob);

    await says(alice, '.exam-score', '400 of 400 points');
    assert.strictEqual(await alice.locator('.exam-review > li').count(), 4);
    assert.deepStrictEqual((await alice.locator('.feedback__verdict').allTextContents()).slice(0, 3), ['Correct!', 'Correct!', 'Correct!']);
    await says(bob, '.exam-score', '0 of 400 points');
    await says(bob, '.feedback__expected', 'Overloading');
    assert.match(await text(alice, '#consent-status'), /were recorded for grading/);

    await says(control, '[data-part="state"]', 'ended');
    assert.match(await text(control, '#leaderboard-panel'), /Scores.*Alice Adams400.*Bob Brown0/s);
    assert.strictEqual(await control.isVisible('#export-panel'), true);

    // A reload shows the results again; closing them is final.
    await alice.reload();
    await says(alice, '.exam-score', '400 of 400 points');
    await alice.click('#exam-leave');
    await confirm(alice);
    await says(alice, '.exam-lead', 'You have left the exam');
    await alice.reload();
    await alice.waitForSelector('.error');
    for (const page of pages) assert.deepStrictEqual(page.errors, []);
  });

  it('gives a student who leaves neither score nor answers', async () => {
    const exam = await open();
    const alice = await exam.join('Alice Adams');
    const bob = await exam.join('Bob Brown');
    await exam.start();
    await onQuestion(alice, 1);
    await alice.click('.option:text-is("TCP")');
    // Not saved yet: the answer goes along with the end.
    await press(alice, '#exam-end');
    await confirm(alice);
    await says(alice, '.exam-lead', 'You have ended your exam.');
    await alice.click('#exam-leave');
    assert.match(await text(alice, 'dialog'), /will not see your score or the correct answers/);
    await confirm(alice);
    await says(alice, '.exam-lead', 'You have left the exam');
    await says(exam.control, row('Alice Adams'), 'finished and left');

    // The way back is closed, with the same page and with a new one.
    await alice.reload();
    await alice.waitForSelector('#join-form');
    await alice.fill('#name', 'Alice Adams');
    await alice.click('#join-btn');
    await says(alice, '#name-error', 'has left the exam');

    await press(bob, '#exam-end');
    await confirm(bob);
    await says(bob, '.exam-score', '0 of 400 points');
    assert.doesNotMatch(alice.frames_.join('\n'), /game_ended|Overloading/);
    await says(exam.control, '#leaderboard-content', 'Alice Adams');
    assert.strictEqual(exam.room().getLeaderboard()[0].score, 100, 'what she answered counts');
  });

  it('keeps the answer through a reload and a dropped connection', async () => {
    const exam = await open();
    const alice = await exam.join('Alice Adams');
    await exam.start();
    await onQuestion(alice, 1);
    await alice.click('.option:text-is("UDP")');
    await saved(alice);
    await alice.reload();
    await onQuestion(alice, 1);
    assert.strictEqual(await text(alice, '.option--selected'), 'UDP');
    await saved(alice);
    await alice.click('.option:text-is("UDP")');
    await alice.click('.option:text-is("TCP")');
    await press(alice, '#exam-next');
    await onQuestion(alice, 2);

    // The connection goes; the work does not stop.
    let blocked = true;
    await alice.routeWebSocket(/\/ws$/, (ws) => { if (blocked) ws.close(); else ws.connectToServer(); });
    exam.socketOf('Alice Adams').terminate();
    await says(alice, '#connection-banner', 'You can carry on with this question');
    await says(exam.control, row('Alice Adams'), 'no connection');
    assert.strictEqual(await alice.evaluate(() => document.getElementById('content').inert), false);
    await alice.fill('#answer', 'overriding');
    await says(alice, '#exam-saved', 'Saving');
    await press(alice, '#exam-next');
    await says(alice, '#notice', 'no connection right now');
    blocked = false;
    await alice.waitForSelector('#connection-banner[hidden]', { state: 'attached', timeout: 15_000 });
    await saved(alice);
    assert.strictEqual(await alice.inputValue('#answer'), 'overriding');
    assert.strictEqual(exam.laneOf('Alice Adams').answers.get(1).answer, 'overriding');
    await press(alice, '#exam-next');
    await onQuestion(alice, 3);
    assert.deepStrictEqual(alice.errors, []);
  });

  it('asks again when the request to end got lost', async () => {
    const exam = await open();
    const alice = await exam.join('Alice Adams');
    await exam.start();
    await onQuestion(alice, 1);
    // The connection is dead, and the page does not know it yet.
    const server = exam.socketOf('Alice Adams');
    server.removeAllListeners('message');
    await press(alice, '#exam-end');
    await confirm(alice);
    await alice.waitForSelector('#exam-end:disabled');
    server.terminate();
    await says(alice, '#notice', 'Your exam has not ended');
    assert.strictEqual(exam.laneOf('Alice Adams').endedBy, null);
    await press(alice, '#exam-end');
    await confirm(alice);
    await says(alice, '.exam-score', '0 of 400');
  });

  it('counts down, tells about extra time, and ends with what is on the screen', async () => {
    const exam = await open();
    const { control } = exam;
    const alice = await exam.join('Alice Adams');
    const bob = await exam.join('Bob Brown');

    // Before the start already.
    await control.click(`${row('Bob Brown')} button:text-is("Time…")`);
    await control.fill('#extra-minutes', '10');
    assert.match(await text(control, 'dialog'), /60 \+ 10 = 70 minutes in total/);
    await control.click('#extra-minutes-set');
    await says(bob, '.exam-rules', 'You have 70 minutes');
    await says(control, row('Bob Brown'), '+10 min');

    await exam.start();
    await onQuestion(alice, 1);
    assert.match(await text(alice, '#exam-time'), /^(60|59) min left$/);
    assert.match(await text(bob, '#exam-time'), /^(70|69) min left$/);
    await says(control, '[data-part="time"]', '(1 with extra time)');

    await control.click('[data-part="time-for-all"]');
    await control.fill('#extra-minutes', '5');
    await control.press('#extra-minutes', 'Enter');
    await says(alice, '#notice', 'you now have 65 minutes in total');
    await says(alice, '#exam-time', '65 min left');
    // What the lecturer cannot have is explained, not swallowed.
    await control.click('[data-part="time-for-all"]');
    await control.fill('#extra-minutes', '541');
    await control.click('#extra-minutes-set');
    assert.match(await text(control, 'dialog'), /A whole number from 0 to 540/);
    await control.keyboard.press('Escape');
    assert.strictEqual(exam.room().exam.extraForAll, 5);

    // Four seconds before the end, with an answer that has not been saved.
    exam.pass(65 - 4 / 60);
    exam.socketOf('Alice Adams').send(JSON.stringify({ type: 'exam_time', minutes: 65, timeRemainingMs: 4000 }));
    await says(alice, '#exam-time', '0:0');
    assert.ok(await alice.locator('.exam-bar__time--urgent').count());
    await alice.click('.option:text-is("TCP")');
    await press(alice, '#exam-next');
    await onQuestion(alice, 2);
    await alice.fill('#answer', 'Overloading');
    await press(alice, '#exam-end'); // an open question does not outlive the exam
    await says(alice, '.exam-lead', 'The time is up');
    assert.strictEqual(await alice.locator('dialog').count(), 0);
    assert.strictEqual(exam.laneOf('Alice Adams').answers.get(1).answer, 'Overloading');
    await onQuestion(bob, 1);

    await control.click('[data-part="end"]');
    assert.match(await text(control, 'dialog'), /1 student is still working/);
    await confirm(control);
    await says(alice, '.exam-score', '200 of 400');
    await says(bob, '.exam-score', '0 of 400');
  });

  describe('the time left, on a phone whose clock is off', () => {
    /** Alice in an exam of 60 minutes; her phone is two hours slow. */
    async function onFirstQuestion() {
      const exam = await open();
      const alice = await exam.join('Alice Adams', { clockOffset: -120 * MINUTE });
      await exam.start();
      await onQuestion(alice, 1);
      assert.match(await text(alice, '#exam-time'), /^(60|59) min left$/);
      return { exam, alice };
    }

    /** The time the page shows once it has drawn it again. */
    async function nextTime(page) {
      await page.evaluate(() => { document.getElementById('exam-time').textContent = 'old'; });
      await page.waitForFunction(() => document.getElementById('exam-time').textContent !== 'old');
      return text(page, '#exam-time');
    }

    it('stays right, and the question open, when the phone corrects its clock', async () => {
      const { exam, alice } = await onFirstQuestion();
      await alice.evaluate(() => { window.clockOffset = 0; });
      assert.match(await nextTime(alice), /^(60|59) min left$/);
      assert.strictEqual(await alice.evaluate(() => document.getElementById('content').inert), false);
      await alice.click('.option:text-is("TCP")');
      await saved(alice);
      await press(alice, '#exam-next');
      await onQuestion(alice, 2);
      assert.ok(exam.laneOf('Alice Adams').answers.has(0));
      assert.deepStrictEqual(alice.errors, []);
    });

    it('goes on while the phone sleeps, although the monotonic clock then stops', async () => {
      const { alice } = await onFirstQuestion();
      await sleepPhone(alice, 20 * MINUTE);
      assert.match(await nextTime(alice), /^(40|39) min left$/);
    });
  });

  it('says so when the lecturer ends an exam, or removes somebody', async () => {
    const exam = await open({ ...QUIZ, showCorrectAnswers: undefined });
    const { control } = exam;
    const alice = await exam.join('Alice Adams');
    const bob = await exam.join('Bob Brown');
    assert.match(await text(alice, '.exam-rules'), /Your score appears here once/);
    await exam.start();
    await onQuestion(bob, 1);
    await control.click(`${row('Bob Brown')} .participants-list__remove`);
    assert.match(await text(control, 'dialog'), /start from the beginning/);
    await confirm(control);
    await says(bob, '.error', 'Your lecturer has removed you from the exam.');
    await says(control, row('Bob Brown'), 'removed');
    await control.click('[data-part="end"]');
    await confirm(control);
    await says(alice, '.exam-score', '0 of 400');
    assert.strictEqual(await alice.locator('.exam-review').count(), 0);
    assert.doesNotMatch(alice.frames_.join('\n'), /expected|Overloading/);
  });

  it('lets a latecomer in, and a student on another device', async () => {
    const exam = await open();
    const { control } = exam;
    const alice = await exam.join('Alice Adams');
    await exam.start();
    await onQuestion(alice, 1);
    await press(alice, '#exam-next');
    await confirm(alice);
    await onQuestion(alice, 2);
    exam.pass(20);

    const late = await newPage();
    await late.goto(`${statics.origin}/join.html?room=${exam.roomId}`);
    await late.waitForSelector('#join-form');
    assert.match(await text(late, '#room-state'), /already running.*let you in/);
    assert.strictEqual(await text(late, '#join-btn'), 'Ask to be let in');
    await late.fill('#name', 'Late Lana');
    await late.click('#join-btn');
    await says(late, '.exam-lead', 'Your lecturer has to let you in');
    await says(control, '.admission', 'New: starts from the beginning');

    // A dropped connection asks again by itself.
    [...quizServer.wss.clients].find((ws) => ws.role === 'applicant').terminate();
    await control.waitForFunction(() => document.querySelectorAll('.admission').length === 0);
    await says(control, '.admission', 'Late Lana');
    await control.click('.admission button:text-is("Let in")');
    await onQuestion(late, 1);
    assert.match(await text(late, '#exam-time'), /^(40|39) min left$/);
    await control.waitForSelector('[data-part="admissions"]', { state: 'hidden' });

    // Alice's other phone.
    const phone = await exam.join('alice adams');
    await says(control, '.admission--connected', 'connected right now');
    await control.click('.admission button:text-is("Let in")');
    await onQuestion(phone, 2);
    await says(alice, '.error', 'continued in another tab');

    // And one who is not let in.
    const stranger = await exam.join('Some Stranger');
    await control.click('.admission button:text-is("Refuse")');
    await says(stranger, '.error', 'Your lecturer has not let you in');
    // The name is being used by somebody who waits already.
    const first = await exam.join('Same Name');
    const second = await newPage();
    await second.goto(`${statics.origin}/join.html?room=${exam.roomId}`);
    await second.fill('#name', 'Same Name');
    await second.click('#join-btn');
    await says(second, '#name-error', 'already in use');
    await first.close();

    // Those who are still waiting when it is over learn that.
    const waiting = await exam.join('Waiting Willi');
    await says(waiting, '.exam-lead', 'let you in');
    await control.click('[data-part="end"]');
    assert.match(await text(control, 'dialog'), /1 person is waiting to be let in, and will not be/);
    await confirm(control);
    await says(waiting, '.error', 'already finished');
  });

  it('lets a student leave the lobby', async () => {
    const exam = await open();
    const alice = await exam.join('Alice Adams');
    await alice.click('#exam-leave');
    await confirm(alice);
    await says(alice, '.exam-lead', 'You have left the exam');
    await says(exam.control, '[data-part="counts"]', '0 students joined');
    assert.strictEqual(await exam.control.isVisible('[data-part="nobody"]'), true);
  });

  it('has the lecturer look over the short answers, and exports the result', async () => {
    const exam = await open();
    const { control } = exam;
    const alice = await exam.join('Alice Adams');
    await exam.start();
    await onQuestion(alice, 1);
    await press(alice, '#exam-next');
    await confirm(alice);
    await onQuestion(alice, 2);
    await alice.fill('#answer', 'same name');
    await press(alice, '#exam-end');
    await confirm(alice);
    await says(alice, '.exam-score', '0 of 400');
    await says(control, '.answer-group', 'same name');
    await control.click('.answer-group__toggle:text-is("Accept")');
    await says(alice, '.exam-score', '100 of 400');
    await says(alice, '#notice', 'gone over the answers again');
    await says(control, '#leaderboard-content', '100');
    await says(control, '.answer-group', 'accepted by you');

    // Reopened, the control view still has it all.
    await control.reload();
    await says(control, '.answer-group', 'accepted by you');
    const [file] = await Promise.all([control.waitForEvent('download'), control.click('#btn-download')]);
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    const csv = Buffer.concat(chunks).toString();
    assert.match(csv, /Mode,Student-driven exam\r\nMinutes,60\r\nQuestions,4\r\n/);
    assert.match(csv, /Alice Adams,,100,,0,same name,100,,0,,0/);
    await control.click('.answer-group__toggle:text-is("Undo")');
    await says(alice, '.exam-score', '0 of 400');
  });

  it('never takes the lecturer\'s markup for its own elements', async () => {
    const ids = pageIds('join.html', 'js/quiz-client.js', 'js/answer-fields.js', 'js/exam-page.js', 'js/confirm-dialog.js');
    const markup = collidingMarkup(ids);
    const exam = await open({
      ...QUIZ,
      questions: QUESTIONS.map((question) => ({
        ...question,
        text: question.text + markup,
        ...(question.options ? { options: question.options.map((option) => `${option}${markup}`) } : {})
      }))
    });
    const alice = await exam.join('Alice Adams');
    await exam.start();
    for (let n = 1; n <= 3; n++) {
      await onQuestion(alice, n);
      assert.deepStrictEqual(await alice.evaluate(strayPictures, ids), []);
      await alice.click('button#exam-next');
      await alice.click('dialog[open] button#confirm-dialog-confirm');
    }
    await onQuestion(alice, 4);
    await alice.fill('input#answer', '32');
    await alice.click('button#exam-end');
    await alice.click('dialog[open] button#confirm-dialog-confirm');
    await says(alice, '.exam-score', '100 of 400');
    assert.deepStrictEqual(await alice.evaluate(strayPictures, ids), []);
    assert.deepStrictEqual(alice.errors, []);
  });

  it('speaks German', async () => {
    const exam = await open();
    const alice = await exam.join('Alice Adams', { locale: 'de-DE' });
    await exam.start();
    await says(alice, '#exam-position', 'Frage 1 von 4');
    await press(alice, '#exam-end');
    assert.match(await text(alice, 'dialog'), /Es gibt noch 3 Fragen/);
    await confirm(alice);
    await says(alice, '.exam-score', '0 von 400 Punkten');
  });
});
