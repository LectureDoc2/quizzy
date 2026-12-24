/**
 * Practice mode in the browser: the list of practice quizzes, and a game
 * played on the join page with nobody presenting.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createQuizServer } from '@quizzy/server/server.js';
import { buildPracticeCatalog } from '@quizzy/server/practice-catalog.js';
// In-process: these tests are about the practice page, not rendering.
import { prepareQuiz } from '@quizzy/server/quiz-pipeline.js';
import { startStaticServer, launchBrowser, openPage } from './harness.js';
import { loopbackHost } from '@quizzy/server/test/loopback.js';
import { pageIds, collidingMarkup, strayPictures } from './colliding-ids.js';

const QUIZZES = {
  geo: {
    title: 'Geo <b>graphy</b>',
    questions: [{ type: 'multiple-choice', text: 'Capital?', options: ['Bonn', 'Berlin'], correctIndices: [1] }]
  },
  net: {
    title: 'Networks',
    questions: [
      { type: 'multiple-choice', text: 'Pick TCP', options: ['TCP', 'UDP'], correctIndices: [0] },
      { type: 'estimation', text: 'Bits in an IPv6 address?', correctAnswer: 128 }
    ]
  },
  tor: { title: 'Onion Routing', questions: [{ type: 'estimation', text: 'Hops?', correctAnswer: 3 }] },
  misc: { title: 'Miscellany', questions: [{ type: 'estimation', text: 'Answer?', correctAnswer: 42 }] }
};

/** Every id of the join page, in a quiz's markup; see colliding-ids.js. */
const IDS = pageIds('join.html', 'js/quiz-client.js', 'js/answer-fields.js');
QUIZZES.ids = {
  title: 'Colliding IDs',
  questions: [
    {
      type: 'multiple-choice',
      text: `Pick TCP ${collidingMarkup(IDS)}`,
      options: [`TCP ${collidingMarkup(IDS)}`, 'UDP'],
      correctIndices: [0]
    },
    { type: 'estimation', text: `Bits in an IPv6 address? ${collidingMarkup(IDS)}`, correctAnswer: 128 }
  ]
};

async function catalog(entries, resultsSeconds = 30) {
  return (await buildPracticeCatalog(
    { resultsSeconds, quizzes: entries }, (file) => QUIZZES[file], { prepareQuiz }
  )).catalog;
}

const FULL = [
  { id: 'geo', category: 'Geography', file: 'geo', description: 'Cities <i>and</i> rivers' },
  { id: 'net', category: 'Security', file: 'net' },
  { id: 'misc', file: 'misc' },
  { id: 'tor', category: 'Security', file: 'tor' }
];

describe('Practice (browser, full stack)', () => {
  let quizServer;
  let statics;
  let browser;
  const pages = [];

  before(async () => {
    quizServer = createQuizServer({ heartbeatIntervalMs: 60_000 });
    const backendPort = await quizServer.listen(0, loopbackHost());
    statics = await startStaticServer(backendPort);
    browser = await launchBrowser();
  });

  after(async () => {
    await browser?.close();
    await statics.close();
    await quizServer.close();
  });

  beforeEach(async () => {
    for (const page of pages.splice(0)) await page.close();
    for (const id of [...quizServer.roomManager.rooms.keys()]) {
      quizServer.roomManager.removeRoom(id);
    }
    quizServer.setPracticeCatalog(await catalog(FULL));
  });

  async function open(path, locale) {
    const page = await openPage(browser, { locale });
    pages.push(page);
    await page.goto(`${statics.origin}/${path}`);
    return page;
  }

  const listView = (page) => page.evaluate(() =>
    [...document.querySelectorAll('details.practice-category')].map((details) => ({
      name: details.querySelector('.practice-category__name').textContent,
      count: details.querySelector('.practice-category__count').textContent,
      open: details.open,
      cards: [...details.querySelectorAll('.practice-card')].map((card) => ({
        href: card.getAttribute('href'),
        title: card.querySelector('.practice-card__title').textContent,
        markup: card.querySelector('.practice-card__title').children.length +
          (card.querySelector('.practice-card__description')?.children.length ?? 0),
        meta: card.querySelector('.practice-card__meta').textContent
      }))
    })));

  it('groups the quizzes by category, in catalog order, uncategorised last', async () => {
    const page = await open('practice.html');
    await page.waitForSelector('details.practice-category');
    const groups = await listView(page);

    assert.deepStrictEqual(groups.map((g) => [g.name, g.count, g.open]), [
      ['Geography', '1 quiz', false],
      ['Security', '2 quizzes', false],
      ['Other', '1 quiz', false]
    ]);
    assert.deepStrictEqual(groups[1].cards.map((c) => c.href), [
      'join.html?practice=net',
      'join.html?practice=tor'
    ]);
    assert.strictEqual(groups[1].cards[0].meta, '2 questions');
    assert.strictEqual(groups[0].cards[0].title, 'Geo <b>graphy</b>', 'catalog text is text, never markup');
    assert.strictEqual(groups[0].cards[0].markup, 0);
  });

  it('opens the only category when there is just one', async () => {
    quizServer.setPracticeCatalog(await catalog([FULL[1], FULL[3]]));
    const page = await open('practice.html');
    await page.waitForSelector('details.practice-category');
    const groups = await listView(page);
    assert.deepStrictEqual(groups.map((g) => [g.name, g.open]), [['Security', true]]);
  });

  describe('finding a quiz', () => {
    const DESCRIBED = [
      { id: 'geo', category: 'Geography', file: 'geo', lecturer: 'Dr. Zoe Adams', lecture: 'Erdkunde', language: 'de',
        description: 'Übung: Städte', keywords: ['<i>maps</i>'] },
      { id: 'net', category: 'Security', file: 'net', lecturer: 'Prof. Dr. Ada Young', language: 'en',
        lecture: ['Networks 2', 'Networks 10'], unit: 'Transport <b>layer</b>', keywords: ['TCP', 'ports'] },
      { id: 'tor', category: 'Security', file: 'tor', lecturer: ['Prof. Dr. Ada Young', 'Dr. Zoe Adams'],
        lecture: 'Networks 10', language: 'en' },
      { id: 'misc', file: 'misc' }
    ];

    const openList = async (path = 'practice.html', locale) => {
      const page = await open(path, locale);
      await page.waitForSelector('.practice-category, .practice-empty');
      return page;
    };
    const state = (page) => page.evaluate(() => ({
      ids: [...document.querySelectorAll('.practice-card')]
        .map((card) => new URLSearchParams(card.getAttribute('href').split('?')[1]).get('practice')),
      open: [...document.querySelectorAll('.practice-category')].map((details) => details.open),
      matches: document.getElementById('practice-matches').textContent,
      reset: document.getElementById('practice-reset').checkVisibility(),
      search: location.search
    }));
    const optionsOf = (page, name) => page.evaluate((id) =>
      [...document.getElementById(id).options].map((option) => option.textContent), `filter-${name}`);
    const visibleFilters = (page) => page.evaluate(() =>
      [...document.querySelectorAll('#practice-filter input, #practice-filter select')]
        .filter((field) => field.checkVisibility()).map((field) => field.id));

    beforeEach(async () => quizServer.setPracticeCatalog(await catalog(DESCRIBED)));

    it('shows what is known about a quiz, as text', async () => {
      const page = await openList();
      const cards = await page.evaluate(() => [...document.querySelectorAll('.practice-card')].map((card) => ({
        course: card.querySelector('.practice-card__course')?.textContent,
        lecturer: card.querySelector('.practice-card__lecturer')?.textContent,
        keywords: [...card.querySelectorAll('.practice-card__keywords span')].map((k) => k.textContent),
        meta: card.querySelector('.practice-card__meta').textContent,
        lang: card.lang,
        markup: card.querySelectorAll('i, b').length
      })));
      assert.deepStrictEqual(cards[0], {
        course: 'Erdkunde', lecturer: 'Dr. Zoe Adams', keywords: ['<i>maps</i>'], meta: '1 question · German', lang: 'de', markup: 0
      });
      assert.deepStrictEqual(cards[1], {
        course: 'Networks 2, Networks 10 · Transport <b>layer</b>', lecturer: 'Prof. Dr. Ada Young',
        keywords: ['TCP', 'ports'], meta: '2 questions · English', lang: 'en', markup: 0
      });
      assert.deepStrictEqual(cards[3], { course: undefined, lecturer: undefined, keywords: [], meta: '1 question', lang: '', markup: 0 });
    });

    it('offers each value once, lecturers by surname and numbers by size', async () => {
      const page = await openList();
      assert.deepStrictEqual(await optionsOf(page, 'lecture'), ['All lectures', 'Erdkunde', 'Networks 2', 'Networks 10']);
      assert.deepStrictEqual(await optionsOf(page, 'lecturer'), ['All lecturers', 'Dr. Zoe Adams', 'Prof. Dr. Ada Young']);
      assert.deepStrictEqual(await optionsOf(page, 'language'), ['All languages', 'English', 'German']);
      const german = await openList('practice.html', 'de-DE');
      assert.deepStrictEqual(await optionsOf(german, 'language'), ['Alle Sprachen', 'Deutsch', 'Englisch']);
    });

    it('searches titles, descriptions and metadata for every word, ignoring case and accents', async () => {
      const page = await openList();
      const found = async (text) => {
        await page.fill('#practice-search', text);
        return (await state(page)).ids;
      };
      assert.deepStrictEqual(await found('NETWORKS'), ['net', 'tor']);
      assert.deepStrictEqual(await found('ubung stadte'), ['geo']);
      assert.deepStrictEqual(await found('young tcp'), ['net']);
      assert.deepStrictEqual(await found('transport'), ['net']);
      assert.deepStrictEqual(await found('german'), ['geo']);
      assert.deepStrictEqual(await found('  '), ['geo', 'net', 'tor', 'misc']);
      assert.strictEqual((await state(page)).search, '', 'the search text stays out of the address');
    });

    it('combines the filters, opens what is left, counts it, and shows all again', async () => {
      const page = await openList();
      assert.deepStrictEqual(await state(page),
        { ids: ['geo', 'net', 'tor', 'misc'], open: [false, false, false], matches: '', reset: false, search: '' });

      await page.selectOption('#filter-lecture', 'Networks 10');
      assert.deepStrictEqual(await state(page), {
        ids: ['net', 'tor'], open: [true], matches: '2 of 4 quizzes', reset: true, search: '?lecture=Networks+10'
      });
      await page.selectOption('#filter-lecturer', 'Dr. Zoe Adams');
      assert.deepStrictEqual((await state(page)).ids, ['tor']);
      await page.selectOption('#filter-language', 'de');
      const nothing = await state(page);
      assert.deepStrictEqual([nothing.ids, nothing.matches], [[], '0 of 4 quizzes']);
      assert.match(await page.textContent('.practice-empty'), /No quiz matches/);

      await page.click('#practice-reset');
      assert.deepStrictEqual(await state(page),
        { ids: ['geo', 'net', 'tor', 'misc'], open: [false, false, false], matches: '', reset: false, search: '' });
      assert.strictEqual(await page.evaluate(() => document.activeElement.tagName), 'SUMMARY');
    });

    it('takes the filters from a link, and has them again after a game', async () => {
      const page = await openList('practice.html?lecture=networks%2010&lecturer=Nobody&lang=en', 'de-DE');
      assert.deepStrictEqual((await state(page)).ids, ['net', 'tor'], 'an unknown lecturer is ignored');
      assert.strictEqual(await page.inputValue('#filter-lecture'), 'Networks 10');

      await page.selectOption('#filter-lecturer', 'Dr. Zoe Adams');
      assert.strictEqual((await state(page)).search, '?lecture=Networks+10&lecturer=Dr.+Zoe+Adams&lang=en');
      await page.click('.practice-card');
      await page.waitForSelector('#answer');
      await page.goBack();
      await page.waitForSelector('.practice-card');
      assert.deepStrictEqual((await state(page)).ids, ['tor']);
    });

    it('honours the only lecturer in a link when some quizzes have no lecturer', async () => {
      quizServer.setPracticeCatalog(await catalog([DESCRIBED[0], DESCRIBED[3]]));
      const page = await openList('practice.html?lecturer=Dr.+Zoe+Adams');
      assert.deepEqual((await state(page)).ids, ['geo']);
      assert.deepEqual(await optionsOf(page, 'lecturer'), ['All lecturers', 'Dr. Zoe Adams']);
      await page.click('#practice-reset');
      assert.deepEqual((await state(page)).ids, ['geo', 'misc']);
      assert.equal((await state(page)).search, '');
    });

    it('offers only filters with something to choose between', async () => {
      quizServer.setPracticeCatalog(await catalog(FULL));
      assert.deepStrictEqual(await visibleFilters(await openList()), ['practice-search']);
      quizServer.setPracticeCatalog(await catalog(DESCRIBED.slice(1, 3)));
      assert.deepStrictEqual(await visibleFilters(await openList()),
        ['practice-search', 'filter-lecture', 'filter-lecturer']);
      quizServer.setPracticeCatalog(await catalog(DESCRIBED.slice(1, 2)));
      assert.deepStrictEqual(await visibleFilters(await openList('practice.html?language=en')), []);
    });
  });

  it('says when there is nothing to practise', async () => {
    quizServer.setPracticeCatalog(await catalog([]));
    const page = await open('practice.html');
    await page.waitForSelector('.practice-empty');
  });

  it('plays a game from the list to the final score', async () => {
    const page = await open('practice.html');
    await page.waitForSelector('details.practice-category');
    await page.click('details.practice-category:nth-of-type(2) summary');
    await page.click('a[href="join.html?practice=net"]');

    await page.waitForSelector('.option');
    const start = await page.evaluate(() => ({
      heading: document.getElementById('page-title').textContent,
      roomCodeHidden: document.querySelector('.room-code').hidden,
      url: location.search
    }));
    assert.strictEqual(start.heading, 'Networks');
    assert.ok(start.roomCodeHidden, 'nobody else can join, so there is no code to show');
    assert.match(start.url, /^\?practice=net&room=[A-Z2-9]{6}$/);

    await page.click('.option[data-index="0"]');
    await page.click('#submit-btn');
    await page.waitForSelector('#practice-countdown');
    const results = await page.evaluate(() => ({
      verdict: document.querySelector('.feedback__verdict').textContent.trim(),
      countdown: document.getElementById('practice-countdown').textContent,
      button: document.getElementById('practice-next-btn').textContent,
      leaderboard: !!document.querySelector('.leaderboard')
    }));
    assert.strictEqual(results.verdict, 'Correct!');
    assert.match(results.countdown, /^Next question in (30|29) s$/);
    assert.strictEqual(results.button, 'Next question');
    assert.ok(!results.leaderboard, 'a board of one says nothing');

    await page.click('#practice-next-btn');
    await page.waitForSelector('#answer');
    await page.fill('#answer', '150');
    await page.click('#answer-form #submit-btn');
    await page.waitForSelector('#practice-countdown');
    const estimate = await page.evaluate(() => ({
      verdict: document.querySelector('.feedback__verdict').textContent.trim(),
      text: document.getElementById('content').textContent,
      button: document.getElementById('practice-next-btn').textContent
    }));
    assert.strictEqual(estimate.verdict, 'Within 25 % of the correct answer: 50 points');
    assert.ok(!estimate.text.includes('128'), 'the correct answer is never shown');
    assert.strictEqual(estimate.button, 'Show final score');

    await page.click('#practice-next-btn');
    await page.waitForSelector('.practice-summary__score');
    const final = await page.evaluate(() => ({
      score: document.querySelector('.practice-summary__score').textContent.trim(),
      stats: document.querySelector('.my-stats').textContent.trim(),
      links: [...document.querySelectorAll('.practice-actions a')]
        .map((a) => [a.textContent, a.getAttribute('href')])
    }));
    assert.strictEqual(final.score, '150 of 200 points');
    assert.strictEqual(final.stats, '1 of 2 questions answered correctly');
    assert.deepStrictEqual(final.links, [
      ['Play again', '/join.html?practice=net'],
      ['All practice quizzes', 'practice.html']
    ]);
  });

  it('keeps link labels and SVG drawings without navigation in practice', async () => {
    const quiz = { questions: [{ type: 'estimation', correctAnswer: 1,
      text: '<a href="https://example.org">Read</a><svg width="8" height="8"><circle r="3" /></svg>' }] };
    const result = await buildPracticeCatalog({ quizzes: [{ id: 'draw', file: 'draw' }] }, () => quiz, { prepareQuiz });
    quizServer.setPracticeCatalog(result.catalog);
    const page = await open('join.html?practice=draw');
    await page.waitForSelector('input#answer');
    assert.equal(await page.textContent('[data-quiz-markup] a'), 'Read');
    assert.equal(await page.locator('[data-quiz-markup] [href]').count(), 0);
    assert.equal(await page.locator('[data-quiz-markup] svg circle').count(), 1);
  });

  it('shows colours, gradients and arrowheads in practice', async () => {
    const quiz = { questions: [{ type: 'estimation', correctAnswer: 1, text:
      "<span style='color:#b00020;position:fixed'>Red</span><svg viewBox='0 0 60 20' width='180' height='60'><defs>" +
      "<marker id='tip' markerWidth='6' markerHeight='6' refX='5' refY='3' orient='auto'><path d='M0 0L6 3L0 6z' fill='#b00020'/></marker>" +
      "<linearGradient id='fade'><stop offset='0' stop-color='gold'/><stop offset='1' stop-color='teal'/></linearGradient></defs>" +
      "<rect width='20' height='20' fill='url(#fade)'/><path d='M25 10H55' style='stroke:hsl(350 100% 35%)' marker-end='url(#tip)'/></svg>" }] };
    const result = await buildPracticeCatalog({ quizzes: [{ id: 'colour', file: 'colour' }] }, () => quiz, { prepareQuiz });
    quizServer.setPracticeCatalog(result.catalog);
    const page = await open('join.html?practice=colour');
    await page.waitForSelector('input#answer');
    assert.deepStrictEqual(await page.evaluate(() => {
      const style = (selector) => getComputedStyle(document.querySelector(`[data-quiz-markup] ${selector}`));
      return [style('span').color, style('span').position, style('rect').fill, style('svg > path').stroke, style('svg > path').markerEnd];
    }), ['rgb(176, 0, 32)', 'static', 'url("#fade")', 'rgb(179, 0, 30)', 'url("#tip")']);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  });

  it('plays a game whose markup uses the ids of the page', async () => {
    // Selectors below name the tag, so that they never pick one of the
    // pictures: those carry the same ids.
    quizServer.setPracticeCatalog(await catalog([{ id: 'ids', file: 'ids' }]));
    const page = await open('join.html?practice=ids');
    await page.click('#options > .option[data-index="0"]');
    await page.click('button#submit-btn');
    await page.waitForSelector('p#practice-countdown');
    const results = await page.evaluate(() => ({
      verdict: document.querySelector('.feedback__verdict').textContent.trim(),
      countdown: document.querySelector('p#practice-countdown').textContent,
      button: document.querySelector('button#practice-next-btn').textContent
    }));
    assert.strictEqual(results.verdict, 'Correct!');
    assert.match(results.countdown, /^Next question in (30|29) s$/);
    assert.strictEqual(results.button, 'Next question');
    assert.deepStrictEqual(await page.evaluate(strayPictures, IDS), []);

    await page.click('button#practice-next-btn');
    await page.fill('input#answer', '128');
    await page.press('input#answer', 'Enter');
    await page.waitForSelector('p#practice-countdown');
    assert.strictEqual(await page.textContent('button#practice-next-btn'), 'Show final score');
    await page.click('button#practice-next-btn');
    await page.waitForSelector('.practice-summary__score');
    assert.strictEqual(await page.textContent('.my-stats'), '2 of 2 questions answered correctly');
  });

  it('comes back to the same game after a reload', async () => {
    const page = await open('join.html?practice=net');
    await page.waitForSelector('.option');
    const before = await page.evaluate(() => location.search);
    await page.reload();
    await page.waitForSelector('.option');
    const after = await page.evaluate(() => ({
      url: location.search,
      text: document.getElementById('question-text').textContent
    }));
    assert.strictEqual(after.url, before);
    assert.strictEqual(after.text, 'Pick TCP');
    assert.strictEqual(quizServer.roomManager.practiceRoomCount, 1, 'rejoined rather than started another');
  });

  it('points back to the list for a quiz that is not offered', async () => {
    const page = await open('join.html?practice=gone');
    await page.waitForSelector('.practice-actions');
    const seen = await page.evaluate(() => ({
      error: document.querySelector('.error').textContent,
      links: [...document.querySelectorAll('.practice-actions a')].map((a) => a.textContent)
    }));
    assert.match(seen.error, /not available/);
    assert.deepStrictEqual(seen.links, ['All practice quizzes']);
  });

  describe('in the student\'s language', () => {
    it('speaks German to a German browser, plurals included', async () => {
      const page = await open('practice.html', 'de-DE');
      await page.waitForSelector('details.practice-category');
      const seen = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        title: document.title,
        heading: document.querySelector('h1').textContent,
        privacy: document.querySelector('.join-privacy').textContent
      }));
      assert.deepStrictEqual(
        { lang: seen.lang, title: seen.title, heading: seen.heading },
        { lang: 'de', title: 'Quizzy – Üben', heading: 'Selbstständig üben' }
      );
      assert.match(seen.privacy, /zufälligen Sitzungsschlüssel/);

      const groups = await listView(page);
      assert.deepStrictEqual(groups.map((g) => [g.name, g.count]), [
        ['Geography', '1 Quiz'],
        ['Security', '2 Quizze'],
        ['Sonstiges', '1 Quiz']
      ]);
      assert.strictEqual(groups[1].cards[0].meta, '2 Fragen');
      assert.strictEqual(groups[1].cards[0].href, 'join.html?practice=net', 'the browser chose; nothing to carry');
    });

    it('plays a game in German to the final score', async () => {
      const page = await open('join.html?practice=net', 'de-DE');
      await page.waitForSelector('.option');
      await page.click('.option[data-index="0"]');
      await page.click('#submit-btn');
      await page.waitForSelector('#practice-countdown');
      const results = await page.evaluate(() => ({
        verdict: document.querySelector('.feedback__verdict').textContent.trim(),
        countdown: document.getElementById('practice-countdown').textContent
      }));
      assert.strictEqual(results.verdict, 'Richtig!');
      assert.match(results.countdown, /^Nächste Frage in (30|29) s$/);

      await page.click('#practice-next-btn');
      await page.waitForSelector('#answer');
      await page.fill('#answer', '150');
      await page.click('#answer-form #submit-btn');
      await page.waitForSelector('#practice-countdown');
      assert.strictEqual(
        await page.evaluate(() => document.querySelector('.feedback__verdict').textContent.trim()),
        'Höchstens 25 % von der richtigen Antwort entfernt: 50 Punkte'
      );

      await page.click('#practice-next-btn');
      await page.waitForSelector('.practice-summary__score');
      const final = await page.evaluate(() => ({
        score: document.querySelector('.practice-summary__score').textContent.trim(),
        stats: document.querySelector('.my-stats').textContent.trim(),
        links: [...document.querySelectorAll('.practice-actions a')].map((a) => a.textContent)
      }));
      assert.strictEqual(final.score, '150 von 200 Punkten');
      assert.strictEqual(final.stats, '1 von 2 Fragen richtig beantwortet');
      assert.deepStrictEqual(final.links, ['Noch einmal spielen', 'Zur Übersicht der Übungsquizze']);
    });

    it('lets ?lang= override the browser, and keeps it on every link', async () => {
      const page = await open('practice.html?lang=en', 'de-DE');
      await page.waitForSelector('details.practice-category');
      assert.strictEqual(await page.evaluate(() => document.documentElement.lang), 'en');
      const groups = await listView(page);
      assert.strictEqual(groups[2].name, 'Other');
      assert.strictEqual(groups[1].cards[0].href, 'join.html?practice=net&lang=en');

      await page.click('details.practice-category:nth-of-type(2) summary');
      await page.click('a[href="join.html?practice=net&lang=en"]');
      await page.waitForSelector('.option');
      const game = await page.evaluate(() => ({
        url: location.search,
        submit: document.getElementById('submit-btn').textContent
      }));
      assert.match(game.url, /^\?practice=net&room=[A-Z2-9]{6}&lang=en$/, 'a reload stays in English too');
      assert.strictEqual(game.submit, 'Submit');

      const gone = await open('join.html?practice=gone&lang=en', 'de-DE');
      await gone.waitForSelector('.practice-actions');
      assert.deepStrictEqual(
        await gone.evaluate(() => [...document.querySelectorAll('.practice-actions a')]
          .map((a) => [a.textContent, a.getAttribute('href')])),
        [['All practice quizzes', 'practice.html?lang=en']]
      );
    });
  });
});
