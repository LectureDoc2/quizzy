/**
 * The phone layout audit: every screen a student sees, on every phone in
 * PHONES, checked against a few rules that keep a page usable with a thumb.
 * phone-layout-chromium.test.js and phone-layout-webkit.test.js run it, one
 * engine each, so that the two run in parallel.
 *
 * The rules (see auditLayout() below):
 *  1. overflow   Nothing is wider than the screen, so the page never scrolls
 *                sideways. A wide code block scrolls on its own; that is fine.
 *  2. reach      Every control can be scrolled into view and then ends at
 *                least CLEARANCE_PX above the bottom edge. Safari on an iPhone
 *                sends a tap in the bottom 58pt to its toolbar instead of the
 *                page; see submit-reach.test.js, which found that out.
 *  3. size       Every control is at least 44×44 px, the smallest target a
 *                finger hits reliably. A checkbox counts with its label; a link
 *                inside running text is exempt.
 *  4. covered    Nothing lies on top of a control: at its centre, the element
 *                on top is the control itself.
 *  5. input-font Text fields use at least 16 px text. Below that, Safari on an
 *                iPhone zooms the whole page in when the field is tapped.
 *
 * An intended departure from a rule goes into EXCEPTIONS, with its reason.
 * Each screen is also saved as a screenshot, and test-results/phone-layout/
 * index.html shows them all, for a look at what no rule catches.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQuizServer } from '@quizzy/server/server.js';
import { buildPracticeCatalog } from '@quizzy/server/practice-catalog.js';
import { prepareQuiz } from '@quizzy/server/quiz-pipeline.js';
import { gallerySuffix, startStaticServer, launchBrowser, openPage, tokenFor, connectSocket, PHONES } from './harness.js';
import { loopbackHost, originFor } from '@quizzy/server/test/loopback.js';

/** Where the screenshots go; test-results/ is not checked in. */
export const SCREENSHOTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-results', 'phone-layout' + gallerySuffix);

const RULES = {
  /** Safari's 58pt strip, and a margin; the same as submit-reach.test.js. */
  clearance: 72,
  minTarget: 44,
  minInputFont: 16
};

/**
 * Departures from the rules that are intended. Each names the rule, the
 * element as the audit describes it (a substring is enough), optionally the
 * screen, and why it is all right.
 *
 * @type {{rule: string, element: string, screen?: RegExp, reason: string}[]}
 */
const EXCEPTIONS = [
  {
    rule: 'size', element: 'button#consent-toggle',
    reason: 'A full-width secondary action, 32 px tall, kept compact on purpose: it sits above ' +
      'every screen of a quiz that asks for consent, and is rarely used (decided 2026-12-11).'
  },
  {
    rule: 'size', element: 'button.ordering__move',
    reason: 'The two arrows share the height of their item, so on a one-line item each is 30-40 px. ' +
      'Dragging by the handle is the main way to reorder; 44 px each would make every item 88 px ' +
      'tall and a six-item list about 200 px longer (decided 2026-12-11).'
  }
];

export async function phoneProblems(page, screen, used) {
  return (await page.evaluate(auditLayout, { ...RULES, width: page.viewportSize().width })).filter((problem) => {
    const exception = EXCEPTIONS.find((e) => e.rule === problem.rule &&
      problem.element.includes(e.element) && (!e.screen || e.screen.test(screen)));
    if (exception) used?.add(exception);
    return !exception;
  });
}

/**
 * The audit, run inside the page. Returns one entry per broken rule; an empty
 * list is a pass. Scrolls the page while it works, and back to the top.
 * Chromium can expand innerWidth to fit overflowing content on a phone,
 * so measure against the configured phone width.
 */
function auditLayout({ clearance, minTarget, minInputFont, width }) {
  const problems = [];
  const height = window.innerHeight;
  const root = document.documentElement;
  const round = Math.round;

  const describe = (el) => {
    let name = el.tagName.toLowerCase();
    if (el.id) name += `#${el.id}`;
    const classes = [...el.classList].slice(0, 2);
    if (classes.length > 0) name += `.${classes.join('.')}`;
    const text = (el.getAttribute('aria-label') || el.value || el.textContent || '')
      .replace(/\s+/g, ' ').trim().slice(0, 30);
    return text ? `${name} "${text}"` : name;
  };
  // While a modal dialog is open, the browser makes everything outside it inert.
  const modal = document.querySelector('dialog:modal');
  const shown = (el) => el.checkVisibility({ checkVisibilityCSS: true }) && !el.closest('[inert]') &&
    (!modal || modal.contains(el));
  const box = (el) => el.getBoundingClientRect();

  // 1. Nothing wider than the screen. Reported where the overflow starts:
  //    an element that sticks out while its parent does not.
  const clips = (el) => getComputedStyle(el).overflowX !== 'visible';
  if (root.scrollWidth > width + 1) {
    const sticksOut = (el) => {
      const r = box(el);
      return r.width > 0 && (r.right > width + 1 || r.left < -1);
    };
    for (const el of document.body.querySelectorAll('*')) {
      if (!el.checkVisibility({ checkVisibilityCSS: true }) || !sticksOut(el)) continue;
      const parent = el.parentElement;
      if (parent !== document.body && sticksOut(parent)) continue;
      let ancestor = parent;
      let contained = false;
      for (; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        if (clips(ancestor)) { contained = true; break; }
      }
      if (contained) continue;
      problems.push({ rule: 'overflow', element: describe(el),
        detail: `spans ${round(box(el).left)}..${round(box(el).right)} px of a ${width} px wide screen` });
    }
    if (problems.length === 0) {
      problems.push({ rule: 'overflow', element: 'html', detail: `the page is ${root.scrollWidth} px wide, the screen ${width} px` });
    }
  }

  const controls = [...document.querySelectorAll(
    'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], ' +
    '[tabindex]:not([tabindex="-1"]), .option:not(.feedback__option), #ordering .ordering__item'
  )].filter(shown).filter((el) => box(el).width > 0 && box(el).height > 0);

  /** What a finger has to hit: a checkbox's label, or the control itself. */
  const targetOf = (el) => {
    if (el.matches('input[type="checkbox"], input[type="radio"]')) {
      return el.closest('label') || (el.id && document.querySelector(`label[for="${el.id}"]`)) || el;
    }
    return el;
  };
  const fixed = (el) => {
    for (let node = el; node; node = node.parentElement) {
      if (getComputedStyle(node).position === 'fixed') return true;
    }
    return false;
  };
  const pageBottom = Math.max(root.scrollHeight, height);

  for (const el of controls) {
    const target = targetOf(el);
    const name = describe(el);

    // 2. Reachable clear of the bottom strip.
    const r = box(target);
    if (fixed(target)) {
      if (r.bottom > height - clearance) {
        problems.push({ rule: 'reach', element: name,
          detail: `fixed to the screen, ending ${round(height - r.bottom)} px above its bottom edge` });
      }
    } else {
      const bottom = r.bottom + window.scrollY;
      if (bottom > pageBottom - clearance) {
        problems.push({ rule: 'reach', element: name,
          detail: `ends ${round(pageBottom - bottom)} px above the end of the page, less than ${clearance} px` });
      }
    }

    // 3. Big enough for a finger, except a link in running text.
    const inlineLink = el.tagName === 'A' && getComputedStyle(el).display === 'inline';
    if (!inlineLink && (r.width < minTarget || r.height < minTarget)) {
      problems.push({ rule: 'size', element: name,
        detail: `${round(r.width)}×${round(r.height)} px, less than ${minTarget}×${minTarget}` });
    }

    // 4. On top where it is shown.
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    const c = box(target);
    const x = Math.min(Math.max(c.left + c.width / 2, 0), width - 1);
    const y = Math.min(Math.max(c.top + c.height / 2, 0), height - 1);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit) || hit === target || target.contains(hit))) {
      problems.push({ rule: 'covered', element: name, detail: `covered by ${hit ? describe(hit) : 'nothing at all'}` });
    }

    // 5. Text fields that do not make Safari zoom in.
    const textField = el.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="color"], [type="file"])');
    const fontSize = parseFloat(getComputedStyle(el).fontSize);
    if (textField && fontSize < minInputFont) {
      problems.push({ rule: 'input-font', element: name, detail: `${fontSize} px text, less than ${minInputFont}` });
    }
  }

  window.scrollTo(0, 0);
  return problems;
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* ------------------------------------------------------------------ quizzes */

const LONG_TEXT =
  'A server takes requests from many clients at once. Each request is handled by a worker ' +
  'thread from a fixed-size pool; when the pool is exhausted, new requests wait in a bounded ' +
  'queue. Consider the configuration below and decide which of the statements are correct.' +
  '<pre><code>pool.size = 8\nqueue.capacity = 100\nrequest.timeout = 30s\nkeepAlive = true</code></pre>';

const STATEMENTS = [
  'At most eight requests are processed at the same time.',
  'The ninth concurrent request is rejected immediately with an error.',
  'Up to one hundred requests can wait while all workers are busy.',
  'A request that waits longer than thirty seconds in the queue may time out.',
  'Keep-alive means that each request opens a fresh TCP connection.',
  'Increasing the queue capacity always reduces the response time.',
  'A larger pool can increase throughput if requests mostly wait for I/O.',
  'The configuration guarantees that no request is ever dropped.'
];

const LONG_CHOICE = { type: 'multiple-choice', text: LONG_TEXT, options: STATEMENTS, correctIndices: [0, 2, 3, 6] };

/** A live quiz with every question type, long, and a short one at the end. */
const LIVE_QUIZ = {
  title: 'Thread Pools, Queues and Timeouts in Request Handling',
  secret: 'phone-layout-secret',
  recordResults: 'named',
  showCorrectAnswers: true,
  questions: [
    LONG_CHOICE,
    { type: 'ordering', text: `${LONG_TEXT} Order the statements as listed.`, options: STATEMENTS.slice(0, 6) },
    {
      type: 'short-answer',
      text: `${LONG_TEXT} ${STATEMENTS.join(' ')} Where do waiting requests go?`,
      acceptedAnswers: ['Queue', 'bounded queue']
    },
    {
      type: 'estimation',
      text: `${LONG_TEXT} ${STATEMENTS.join(' ')} How many requests can be in the system at once?`,
      correctAnswer: 108
    },
    { type: 'multiple-choice', text: 'Which protocol is connection-oriented?', options: ['TCP', 'UDP'], correctIndices: [0] },
    {
      type: 'estimation',
      text: 'How many milliseconds may a request wait in the queue at most?',
      correctAnswer: 1250,
      bands: [{ within: 2.5, points: 100 }, { within: 12.5, points: 50 }, { within: 37.5, points: 10 }]
    }
  ]
};

/** A student-driven exam, in a fixed order, so that every phone sees the same screens. */
const EXAM_QUIZ = {
  title: 'Final Exam: Thread Pools, Queues and Timeouts',
  secret: 'phone-layout-secret',
  mode: 'exam',
  examMinutes: 90,
  showCorrectAnswers: true,
  questions: [
    { ...LONG_CHOICE, randomOrder: true, number: 1 },
    { ...LIVE_QUIZ.questions[2], number: 2, after: 1 },
    { ...LIVE_QUIZ.questions[1], number: 3, after: 2 },
    { ...LIVE_QUIZ.questions[5], number: 4, after: 3 }
  ]
};

const PRACTICE_QUIZZES = {
  pool: {
    title: 'Thread Pools, Queues and Timeouts in Request Handling',
    questions: [LONG_CHOICE, { type: 'estimation', text: 'Bits in an IPv6 address?', correctAnswer: 128 }]
  },
  tcp: { title: 'TCP', questions: [{ type: 'estimation', text: 'Handshake messages?', correctAnswer: 3 }] }
};

const PRACTICE_CATALOG = [
  { id: 'pool', category: 'Distributed Systems and Concurrency Control', file: 'pool',
    description: 'Worker pools, bounded queues, back-pressure and what happens to a request that waits too long.',
    lecturer: ['Prof. Dr.-Ing. Maximiliane Oberhuber-Leutheusser', 'Dr. Ada Lovelace'],
    lecture: ['Verteilte Systeme und Nebenläufigkeitskontrolle für Fortgeschrittene', 'Betriebssysteme 2'],
    unit: 'Threadpools, Warteschlangen und Zeitüberschreitungen', language: 'en',
    keywords: ['Thread', 'Queue', 'Back-pressure', 'Zeitüberschreitungsbehandlung', 'Timeouts', 'Server'] },
  { id: 'tcp', category: 'Distributed Systems and Concurrency Control', file: 'tcp', language: 'de',
    lecturer: 'Dr. Ada Lovelace', lecture: 'Betriebssysteme 2' },
  { id: 'tcp-security', category: 'Security', file: 'tcp' },
  { id: 'tcp-misc', file: 'tcp' }
];

/* -------------------------------------------------------------------- tests */

/**
 * The audit for one engine: per phone, a live quiz, an exam and a practice game, each
 * walked from the first screen to the last, with every screen its own subtest.
 *
 * @param {'chromium'|'webkit'} engine
 */
export function definePhoneLayoutTests(engine) {
  describe(`Phone layout in ${engine} (browser, full stack)`, () => {
    let quizServer;
    let backendPort;
    let statics;
    let browser;
    const sockets = [];
    const used = new Set();

    before(async () => {
      rmSync(join(SCREENSHOTS, engine), { recursive: true, force: true });
      quizServer = createQuizServer({ heartbeatIntervalMs: 60_000 });
      backendPort = await quizServer.listen(0, loopbackHost());
      statics = await startStaticServer(backendPort);
      quizServer.setPracticeCatalog((await buildPracticeCatalog(
        { resultsSeconds: 60, quizzes: PRACTICE_CATALOG }, (file) => PRACTICE_QUIZZES[file], { prepareQuiz }
      )).catalog);
      browser = await launchBrowser(engine);
    });

    after(async () => {
      for (const ws of sockets) {
        try { ws.terminate(); } catch { /* already gone */ }
      }
      await browser?.close();
      await statics?.close();
      await quizServer?.close();
      writeGallery();
    });

    const socket = async () => {
      const ws = connectSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
      sockets.push(ws);
      await ws.opened;
      return ws;
    };

    /** Screenshot, audit, and report `screen` as a subtest of `t`. */
    function checker(t, page, phone, walk) {
      let number = 0;
      return (screen) => {
        number++;
        const file = join(SCREENSHOTS, engine, slug(phone), `${walk}-${String(number).padStart(2, '0')}-${slug(screen)}.png`);
        return t.test(screen, async () => {
          mkdirSync(dirname(file), { recursive: true });
          await page.screenshot({ path: file, fullPage: true });
          const problems = await phoneProblems(page, screen, used);
          assert.deepStrictEqual(problems.map((p) => `${p.rule}: ${p.element}: ${p.detail}`), [],
            `${engine}, ${phone}, ${screen} (screenshot: ${file})`);
        });
      };
    }

    const onQuestion = (page, n) => page.waitForFunction(
      (text) => document.getElementById('question-progress')?.textContent === text &&
        document.getElementById('submit-btn'),
      `Question ${n} of ${LIVE_QUIZ.questions.length}`
    );

    for (const [phone, options] of Object.entries(PHONES)) {
      it(`${phone}: a live quiz, from joining to the final results`, async (t) => {
        const page = await openPage(browser, options);
        const check = checker(t, page, phone, 'live');
        try {
          await page.goto(`${statics.origin}/join.html`);
          await page.waitForSelector('.error');
          await check('a link without a room');

          const presenter = await socket();
          presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`${engine}-${phone}`, LIVE_QUIZ), quiz: LIVE_QUIZ });
          const { roomId } = await presenter.take('room_created', 15_000);
          // Somebody who never answers keeps each question open until it is ended,
          // with a name as long as real names get, for the leaderboard.
          const bob = await socket();
          bob.sendJson({ type: 'join_room', roomId, name: 'Karl-Theodor Maria Nikolaus Johann Jacob Philipp Franz Joseph Sylvester Freiherr von und zu Guttenberg' });
          await bob.take('joined');

          await page.goto(`${statics.origin}/join.html?room=${roomId}`);
          await page.waitForSelector('#join-form');
          await check('join form, asking for consent');
          await page.fill('#name', 'Alice Adams');
          await page.check('#consent');
          await page.click('#join-btn');
          await page.waitForSelector('.waiting');
          await check('waiting for the start');

          // A second student whose connection drops, and stays down.
          const carol = await openPage(browser, options);
          try {
            await carol.goto(`${statics.origin}/join.html?room=${roomId}`);
            await carol.waitForSelector('#join-form');
            await carol.fill('#name', 'Carol Clark');
            await carol.click('#join-btn');
            await carol.waitForSelector('.waiting');
            await carol.routeWebSocket(/\/ws$/, (ws) => ws.close());
            const room = quizServer.roomManager.getRoom(roomId);
            const [carolSocket] = [...room.participants].find(([, p]) => p.name === 'Carol Clark');
            carolSocket.terminate();
            await carol.waitForSelector('#connection-banner:not([hidden])');
            await checker(t, carol, phone, 'live-carol')('waiting, reconnecting');
          } finally {
            await carol.close();
          }

          presenter.sendJson({ type: 'start_game' });
          await onQuestion(page, 1);
          await check('multiple choice, long');
          for (const index of [0, 2, 3, 6]) await page.click(`.option[data-index="${index}"]`);
          await page.click('#submit-btn');
          await page.waitForFunction(() => document.getElementById('submit-btn').textContent === 'Submitted ✓');
          await page.click('.option[data-index="6"]');
          await page.waitForSelector('#submit-btn.submit--resubmit:not(:disabled)');
          await check('multiple choice, answer changed');
          // Give both screenshots and the reload time on slower CI phones.
          // The remaining questions need only a brief wait for results.
          const room = quizServer.roomManager.getRoom(roomId);
          room.answerGracePeriodMs = 3000;
          presenter.sendJson({ type: 'end_question' });
          await page.waitForSelector('#submit-btn.submit--closed:disabled');
          await check('round closed, awaiting results');
          await page.reload();
          await page.waitForSelector('.waiting:has-text("Round closed")');
          await check('reloaded while the round is closing');
          room.answerGracePeriodMs = 50;
          await page.waitForSelector('.feedback');
          await check('results: multiple choice, right');

          presenter.sendJson({ type: 'next_question' });
          await onQuestion(page, 2);
          await check('ordering, long');
          await page.click('#submit-btn');
          await page.waitForFunction(() => document.getElementById('submit-btn').textContent === 'Submitted ✓');
          presenter.sendJson({ type: 'end_question' });
          await page.waitForSelector('.ordering--feedback');
          await check('results: ordering');

          presenter.sendJson({ type: 'next_question' });
          await onQuestion(page, 3);
          await check('short answer, long');
          await page.fill('#answer', 'Queue');
          await page.click('#submit-btn');
          await page.waitForFunction(() => document.getElementById('submit-btn').textContent === 'Submitted ✓');
          presenter.sendJson({ type: 'end_question' });
          await page.waitForSelector('.feedback__answer');
          await check('results: short answer, right');

          presenter.sendJson({ type: 'next_question' });
          await page.waitForSelector('#answer-form');
          await check('estimation, long');
          await page.fill('#answer', '19,5');
          await page.waitForFunction(() => document.getElementById('answer-reading').textContent !== '');
          await check('estimation, counts as');
          await page.fill('#answer', '1.000,5');
          await page.waitForSelector('#answer-reading.answer-length--exceeded');
          await check('estimation, not a number');
          // The most negative double: shown as a power of ten, not 309 digits.
          await page.fill('#answer', '-1.7976931348623157e308');
          await page.click('#answer-form #submit-btn');
          await page.waitForFunction(() => document.querySelector('#answer-form #submit-btn').textContent === 'Submitted ✓');
          presenter.sendJson({ type: 'end_question' });
          await page.waitForSelector('.feedback__estimate');
          await check('results: estimation, wrong and huge');

          presenter.sendJson({ type: 'next_question' });
          await onQuestion(page, 5);
          await check('multiple choice, short');
          presenter.sendJson({ type: 'end_question' });
          await page.waitForSelector('.feedback');
          await check('results: not answered');

          presenter.sendJson({ type: 'next_question' });
          await page.waitForSelector('#answer-form');
          await page.fill('#answer', '1400'); // 12 % off: the middle band
          await page.click('#answer-form #submit-btn');
          await page.waitForFunction(() => document.querySelector('#answer-form #submit-btn').textContent === 'Submitted ✓');
          presenter.sendJson({ type: 'end_question' });
          await page.waitForSelector('.feedback__estimate');
          await check('results: estimation in a band');

          presenter.sendJson({ type: 'end_game' });
          await page.waitForFunction(() => document.querySelector('.results h2')?.textContent === 'Final Results');
          await check('final results');
          quizServer.roomManager.removeRoom(roomId);
        } finally {
          await page.close();
        }
      });

      it(`${phone}: an exam, from the join form to the results`, async (t) => {
        const page = await openPage(browser, options);
        const check = checker(t, page, phone, 'exam');
        const second = await openPage(browser, options);
        const checkSecond = checker(t, second, phone, 'exam-other');
        const dialog = async (confirmed) => {
          await page.click(`#confirm-dialog-${confirmed ? 'confirm' : 'cancel'}`);
          await page.waitForSelector('dialog', { state: 'detached' });
        };
        const position = (n) => page.waitForFunction(
          (text) => document.getElementById('exam-position')?.textContent === text,
          `Question ${n} of ${EXAM_QUIZ.questions.length}`
        );
        const isSaved = () => page.waitForSelector('#exam-saved.exam-saved--done');
        try {
          const presenter = await socket();
          presenter.sendJson({ type: 'create_room', presenterToken: tokenFor(`exam-${engine}-${phone}`, EXAM_QUIZ), quiz: EXAM_QUIZ });
          const { roomId } = await presenter.take('room_created', 15_000);
          const room = quizServer.roomManager.getRoom(roomId);

          await page.goto(`${statics.origin}/join.html?room=${roomId}`);
          await page.waitForSelector('#join-form');
          await check('join form');
          await page.fill('#name', 'Alice Adams');
          await page.click('#join-btn');
          await page.waitForSelector('.exam-rules');
          await check('lobby with the rules');
          await page.click('#exam-leave');
          await check('leaving the lobby');
          await dialog(false);

          presenter.sendJson({ type: 'start_game' });
          await position(1);
          await check('multiple choice, long');
          await page.click('#exam-next');
          await check('going on without an answer');
          await dialog(false);
          for (const index of [0, 2, 3]) await page.click(`.option[data-index="${index}"]`);
          await isSaved();
          await check('multiple choice, saved');
          await page.click('#exam-next');
          await position(2);
          await page.fill('#answer', 'Queue');
          await isSaved();
          await check('short answer, saved');
          await page.click('#exam-next');
          await position(3);
          await page.click('.ordering__move--down');
          await isSaved();
          await check('ordering, saved');
          await page.click('#exam-next');
          await position(4);
          presenter.sendJson({ type: 'exam_extra_time', participantId: null, minutes: 15 });
          await page.waitForSelector('#notice:not([hidden])');
          await check('last question, more time');

          // The last minute, with the connection gone.
          let blocked = true;
          await page.routeWebSocket(/\/ws$/, (ws) => { if (blocked) ws.close(); else ws.connectToServer(); });
          const [alice] = [...room.participants].find(([, p]) => p.name === 'Alice Adams');
          alice.send(JSON.stringify({ type: 'exam_time', minutes: 105, timeRemainingMs: 59_000 }));
          await page.waitForSelector('.exam-bar__time--urgent');
          alice.terminate();
          await page.waitForSelector('#connection-banner:not([hidden])');
          await page.fill('#answer', '1400');
          await check('last minute, reconnecting');
          blocked = false;
          await page.waitForSelector('#connection-banner[hidden]', { state: 'attached' });
          await isSaved();

          await second.goto(`${statics.origin}/join.html?room=${roomId}`);
          await second.waitForSelector('#join-form');
          await checkSecond('join form, exam running');
          await second.fill('#name', 'Late Lana');
          await second.click('#join-btn');
          await second.waitForSelector('.exam-lead');
          await checkSecond('waiting to be let in');
          const [{ id }] = room.exam.admissions.values();

          await page.click('#exam-end');
          await check('ending the exam');
          await dialog(true);
          await page.waitForSelector('#exam-leave');
          await check('waiting for the others');
          await page.click('#exam-leave');
          await check('leaving without the results');
          await dialog(false);

          presenter.sendJson({ type: 'admit_participant', requestId: id, seat: 'new' });
          await second.waitForSelector('#exam-end');
          await second.click('#exam-end');
          await second.click('#confirm-dialog-confirm');
          await second.waitForSelector('.exam-review');
          await checkSecond('results, nothing answered');
          await second.click('#exam-leave');
          await second.click('#confirm-dialog-confirm');
          await second.waitForFunction(() => document.querySelector('.exam-lead')?.textContent.includes('have left'));
          await checkSecond('left');

          await page.waitForSelector('.exam-review');
          await check('results and review');
          quizServer.roomManager.removeRoom(roomId);
        } finally {
          await second.close();
          await page.close();
        }
      });

      it(`${phone}: a practice game, from the list to the final score`, async (t) => {
        const page = await openPage(browser, options);
        const check = checker(t, page, phone, 'practice');
        try {
          await page.goto(`${statics.origin}/practice.html`);
          await page.waitForSelector('details.practice-category');
          if (await page.locator('.masthead summary').isVisible()) {
            await page.click('.masthead summary');
            await check('site menu');
            await page.click('.masthead summary');
          }
          await page.click('details.practice-category summary');
          await page.waitForSelector('a[href*="practice=pool"]');
          await check('quiz list, one category open');
          await page.selectOption('#filter-lecture', { index: 2 });
          await page.waitForSelector('#practice-reset');
          await check('quiz list, filtered');
          await page.fill('#practice-search', 'nothing has this name');
          await page.waitForSelector('.practice-empty');
          await check('quiz list, no match');
          await page.click('#practice-reset');
          await page.click('details.practice-category summary');

          await page.click('a[href*="practice=pool"]');
          await page.waitForSelector('.option');
          await check('multiple choice, long');
          for (const index of [0, 2, 3, 6]) await page.click(`.option[data-index="${index}"]`);
          await page.click('#submit-btn');
          await page.waitForSelector('#practice-countdown');
          await check('results, with the countdown');

          await page.click('#practice-next-btn');
          await page.waitForSelector('#answer');
          await check('estimation, short');
          await page.fill('#answer', '0.0000001234');
          await page.click('#answer-form #submit-btn');
          await page.waitForSelector('#practice-countdown');
          await check('results: estimation, tiny');
          await page.click('#practice-next-btn');
          await page.waitForSelector('.practice-summary__score');
          await check('final score');

          await page.goto(`${statics.origin}/join.html?practice=gone`);
          await page.waitForSelector('.practice-actions');
          await check('a quiz that is not offered');
        } finally {
          await page.close();
        }
      });
    }

    it('has a reason for each exception, and needs each one', () => {
      for (const exception of EXCEPTIONS) {
        assert.ok(exception.reason?.trim(), `exception without a reason: ${exception.rule} ${exception.element}`);
        assert.ok(used.has(exception), `no screen needs the exception for ${exception.rule} ${exception.element}; remove it`);
      }
    });
  });
}

/** test-results/phone-layout/index.html: every screenshot, by engine and phone. */
function writeGallery() {
  const sections = [];
  for (const engine of readdirSync(SCREENSHOTS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const phone of Object.keys(PHONES)) {
      const dir = join(SCREENSHOTS, engine, slug(phone));
      let files;
      try { files = readdirSync(dir).filter((f) => f.endsWith('.png')).sort(); } catch { continue; }
      const figures = files.map((f) => {
        const src = `${engine}/${slug(phone)}/${f}`;
        const caption = f.replace(/\.png$/, '').replace(/^(live|practice)(-carol)?-\d+-/, '$1: ').replace(/-/g, ' ');
        return `<figure><a href="${src}"><img src="${src}" loading="lazy" alt=""></a><figcaption>${caption}</figcaption></figure>`;
      });
      sections.push(`<h2>${engine}, ${phone}</h2><div class="row">${figures.join('')}</div>`);
    }
  }
  writeFileSync(join(SCREENSHOTS, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Phone layout</title>
<style>body{font:14px system-ui;margin:16px}.row{display:flex;gap:12px;overflow-x:auto;align-items:flex-start}
figure{margin:0;flex:none}img{width:200px;border:1px solid #ccc}figcaption{width:200px}</style>
<h1>Phone layout screenshots</h1>${sections.join('\n')}\n`);
}
