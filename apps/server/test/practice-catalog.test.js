import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  loadPracticeCatalog,
  buildPracticeCatalog,
  emptyPracticeCatalog,
  practiceCatalogFingerprint,
  DEFAULT_RESULTS_SECONDS
} from '../src/practice-catalog.js';

import { prepareQuiz } from '../src/quiz-pipeline.js';
import { createRenderSandbox } from '../src/render-sandbox.js';

const QUIZ = {
  title: 'Catalog Quiz',
  secret: 'not-for-practice',
  questions: [
    { type: 'multiple-choice', text: 'Pick <b>one</b>', options: ['A', 'B'], correctIndices: [0], timeLimit: 20 },
    { type: 'estimation', text: 'How many?', correctAnswer: 42 }
  ]
};

/** What the list says about a quiz whose entry says nothing. */
const NO_METADATA = { lecturer: [], lecture: [], unit: null, keywords: [], language: null };

describe('Practice catalog', () => {
  let dir;
  const write = (name, value) =>
    writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'quizzy-practice-'));
    write('quiz.json', QUIZ);
    write('broken.json', '{ not json');
    write('invalid.json', { title: 'No questions' });
    mkdirSync(join(dir, 'sub'));
    write('sub/nested.json', { ...QUIZ, title: 'Nested' });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  function load(definition) {
    write('practice.json', definition);
    return loadPracticeCatalog(join(dir, 'practice.json'));
  }

  it('limits the whole load, including repeated reads and rendered output', async () => {
    const definition = { quizzes: ['first', 'second'].map(id => ({ id, file: 'quiz.json' })) };
    write('practice.json', definition);
    const run = options => loadPracticeCatalog(join(dir, 'practice.json'), options);
    const maxSourceBytes = Buffer.byteLength(JSON.stringify(definition) + JSON.stringify(QUIZ));
    const source = await run({ maxSourceBytes });
    assert.equal(source.catalog.size, 1);
    assert.match(source.errors[0], /source size limit/);
    assert.strictEqual(source.stoppedEarly, false);
    const rendered = await run({ maxRenderedBytes: Buffer.byteLength(JSON.stringify(QUIZ)) });
    assert.equal(rendered.catalog.size, 1);
    assert.match(rendered.errors[0], /rendered practice quizzes/);
    assert.strictEqual(rendered.stoppedEarly, true);
    const late = await run({ maxLoadMs: 0 });
    assert.match(late.errors[0], /too long/);
    assert.strictEqual(late.stoppedEarly, true);
  });

  it('says whether another try may help', async () => {
    write('practice.json', { quizzes: [{ id: 'a', file: 'quiz.json' }, { id: 'b', file: 'invalid.json' }] });
    const run = async options => (await loadPracticeCatalog(join(dir, 'practice.json'), options)).temporary;
    assert.strictEqual(await run({ prepareQuiz }), false, 'an invalid quiz stays invalid');
    assert.strictEqual(await run({ prepareQuiz, maxLoadMs: 0 }), true);
    const { prepareQuiz: unanswered } = createRenderSandbox({ socketPath: join(dir, 'missing.sock') });
    assert.strictEqual(await run({ prepareQuiz: unanswered }), false, 'whatever the renderer does');
    write('practice.json', { quizzes: [{ id: 'a', file: 'quiz.json' }] });
    assert.strictEqual(await run({ prepareQuiz: unanswered }), true);
    assert.strictEqual(await run({ prepareQuiz }), false, 'without an error there is nothing to try again');
  });

  it('does not promise that another try helps if one of the errors needs a correction', async (t) => {
    const run = async (quizzes, options) => {
      write('practice.json', { quizzes });
      const { errors, temporary } = await loadPracticeCatalog(join(dir, 'practice.json'), options);
      return { errors: errors.map((error) => /Bad ID|worker busy|too long/.exec(error)?.[0]), temporary };
    };
    const good = { id: 'good', file: 'quiz.json' };
    const bad = { id: 'Bad ID', file: 'quiz.json' };
    const busy = () => ({ valid: false, temporary: true, errors: ['worker busy'] });
    assert.deepStrictEqual(await run([bad, good], { prepareQuiz: busy }),
      { errors: ['Bad ID', 'worker busy'], temporary: false });
    assert.deepStrictEqual(await run([good, bad], { prepareQuiz: busy }),
      { errors: ['worker busy', 'Bad ID'], temporary: false });

    // A minute for each quiz, of the two that a catalog may take.
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const slow = () => { now += 61_000; return busy(); };
    assert.deepStrictEqual(await run([bad, good, { ...good, id: 'next' }], { prepareQuiz: slow }),
      { errors: ['Bad ID', 'worker busy', 'worker busy', 'too long'], temporary: false });
    assert.deepStrictEqual(await run([good, { ...good, id: 'next' }], { prepareQuiz: slow }),
      { errors: ['worker busy', 'worker busy', 'too long'], temporary: true });
  });

  it('says what is wrong with the quiz that used up the time', async () => {
    write('practice.json', { quizzes: ['a', 'b'].map((id) => ({ id, file: 'invalid.json' })) });
    const run = (result) => loadPracticeCatalog(join(dir, 'practice.json'), {
      maxLoadMs: 1,
      prepareQuiz: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { valid: false, ...result };
      }
    });
    const broken = await run({ errors: ['line 1: no questions'] });
    assert.strictEqual(broken.errors.length, 2);
    assert.match(broken.errors[0], /^entry 1 \("a"\): the quiz is invalid[^]*no questions/);
    assert.match(broken.errors[1], /too long/);
    assert.strictEqual(broken.temporary, false, 'the quiz has to be corrected');
    assert.strictEqual(broken.stoppedEarly, true);

    const busy = await run({ errors: ['worker busy'], temporary: true });
    assert.match(busy.errors[0], /worker busy/);
    assert.match(busy.errors[1], /too long/);
    assert.strictEqual(busy.temporary, true);
  });

  it('keeps formatting but removes navigation, resource loads and layout styles in practice', async () => {
    const text = '<a href="https://example.org">Read</a><img src="pic"><pre style="text-align:left;">x</pre>';
    const options = ['<svg width="8"><path fill="#fff" stroke="url(other)" /></svg>', '<b style="position:fixed">B</b>'];
    const quiz = { questions: [{ ...QUIZ.questions[0], text, options }] };
    const { catalog, warnings } = await buildPracticeCatalog({ quizzes: [{ id: 'a', file: 'q' }] }, () => quiz);
    const q = catalog.get('a').quiz.questions[0];
    assert.deepEqual(q, prepareQuiz(quiz, { practice: true }).quiz.questions[0]);
    assert.match(prepareQuiz(quiz).quiz.questions[0].text, /href=/);
    assert.equal(q.text, '<a>Read</a><pre style="text-align:left;">x</pre>');
    assert.deepEqual(q.options, ['<svg width="8"><path fill="#fff" /></svg>', '<b>B</b>']);
    assert.ok(warnings.some(w => w.includes('removed href')));
  });

  it('loads entries in file order, with category, description and counts', async () => {
    const { catalog, errors } = await load({
      quizzes: [
        { id: 'b', category: 'Security', file: 'quiz.json', description: 'Second' },
        { id: 'a', file: 'sub/nested.json' }
      ]
    });
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(catalog.publicList(), [
      { id: 'b', category: 'Security', title: 'Catalog Quiz', description: 'Second', ...NO_METADATA, questionCount: 2 },
      { id: 'a', category: null, title: 'Nested', description: null, ...NO_METADATA, questionCount: 2 }
    ]);
    assert.strictEqual(catalog.resultsMs, DEFAULT_RESULTS_SECONDS * 1000);
  });

  it('serves a quiz that went through the pipeline, frozen and without its secret', async () => {
    const { catalog } = await load({ quizzes: [{ id: 'q', file: 'quiz.json' }] });
    const { quiz } = catalog.get('q');
    assert.strictEqual(quiz.secret, undefined);
    assert.ok(Object.isFrozen(quiz) && Object.isFrozen(quiz.questions[0].options));
    // Same treatment as an uploaded quiz: markup is kept, answers stay.
    assert.match(quiz.questions[0].text, /<b>one<\/b>/);
    assert.deepStrictEqual(quiz.questions[0].correctIndices, [0]);
  });

  it('labels each question in plain text, for the usage statistics', async () => {
    const { catalog } = await load({ quizzes: [{ id: 'q', file: 'quiz.json' }] });
    assert.deepStrictEqual(catalog.get('q').questionLabels, ['Pick one', 'How many?']);
  });

  it('never lists answers', async () => {
    const { catalog } = await load({ quizzes: [{ id: 'q', file: 'quiz.json' }] });
    const listed = JSON.stringify(catalog.publicList());
    assert.ok(!listed.includes('correct'));
    assert.ok(!listed.includes('questions'));
  });

  it('honours resultsSeconds and falls back on a nonsensical one', async () => {
    assert.strictEqual((await load({ resultsSeconds: 12, quizzes: [] })).catalog.resultsMs, 12_000);
    const bad = await load({ resultsSeconds: -1, quizzes: [] });
    assert.strictEqual(bad.catalog.resultsMs, DEFAULT_RESULTS_SECONDS * 1000);
    assert.strictEqual(bad.errors.length, 1);
  });

  it('skips broken entries, reports each, and keeps the rest', async () => {
    const { catalog, errors } = await load({
      quizzes: [
        { id: 'ok', file: 'quiz.json' },
        { id: 'ok', file: 'quiz.json' },               // duplicate id
        { id: 'Not Valid', file: 'quiz.json' },        // id pattern
        { id: 'missing', file: 'nope.json' },
        { id: 'broken', file: 'broken.json' },
        { id: 'invalid', file: 'invalid.json' },
        { id: 'cat', category: 7, file: 'quiz.json' },
        { id: 'long', category: 'x'.repeat(101), file: 'quiz.json' },
        { id: 'blank', category: '   ', file: 'quiz.json' },
        'not an object'
      ]
    });
    assert.deepStrictEqual([...catalog.entries.keys()], ['ok']);
    assert.strictEqual(errors.length, 9);
    // The verdict ends the first line; a JSON error's excerpt follows below it.
    assert.ok(errors.every((e) => e.split('\n')[0].endsWith('skipped.')), errors.join('\n'));
  });

  it('skips a student-driven exam: practising it would give its answers away', async () => {
    write('exam.json', {
      title: 'Exam', mode: 'exam', examMinutes: 30,
      questions: [{ type: 'multiple-choice', text: 'Pick one', options: ['A', 'B'], correctIndices: [0], randomOrder: true }]
    });
    const { catalog, errors } = await load({ quizzes: [{ id: 'exam', file: 'exam.json' }, { id: 'quiz', file: 'quiz.json' }] });
    assert.deepStrictEqual(catalog.publicList().map((quiz) => quiz.id), ['quiz']);
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /exam.*only live quizzes can be practised/);
  });

  it('skips an entry whose description is not a string or too long', async () => {
    const { catalog, errors } = await load({
      quizzes: [
        { id: 'number', description: 7, file: 'quiz.json' },
        { id: 'long', description: 'x'.repeat(501), file: 'quiz.json' }
      ]
    });
    assert.strictEqual(catalog.size, 0);
    assert.strictEqual(errors.length, 2);
    assert.ok(errors.every((e) => e.includes('description must be a string of at most 500 characters')), errors.join('\n'));
  });

  it('loads only the first 500 entries, and says so', async () => {
    const { errors } = await load({ quizzes: Array(501).fill('not an object') });
    assert.strictEqual(errors[0], 'only the first 500 of at least 501 quizzes are loaded.');
    assert.strictEqual(errors.length, 1 + 500);
  });

  it('refuses a catalog that is not an object with a "quizzes" or an "include" array', async () => {
    for (const definition of [[], {}, { quizzes: {} }, { quizzes: [], include: 'a.json' }, 'null']) {
      const { catalog, errors } = await load(definition);
      assert.strictEqual(catalog.size, 0);
      assert.deepStrictEqual(errors.map((e) => e.replace(/^.*?: /, '')),
        ['the catalog must be a JSON object with a "quizzes" array, an "include" array, or both.']);
    }
  });

  it('refuses a quiz file outside the catalog directory', async () => {
    const { catalog, errors } = await load({
      quizzes: [
        { id: 'escape', file: '../outside.json' },
        { id: 'absolute', file: '/etc/passwd' }
      ]
    });
    assert.strictEqual(catalog.size, 0);
    assert.ok(errors.every((e) => e.includes('inside the catalog')), errors.join('\n'));
  });

  it('refuses a symbolic link out of the catalog directory, and follows one inside', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'quizzy-outside-'));
    try {
      writeFileSync(join(outside, 'quiz.json'), JSON.stringify(QUIZ));
      symlinkSync(join(outside, 'quiz.json'), join(dir, 'link-out.json'));
      symlinkSync(outside, join(dir, 'linked-directory'));
      symlinkSync(join(dir, 'quiz.json'), join(dir, 'link-in.json'));
      const { catalog, errors } = await load({
        quizzes: [
          { id: 'out', file: 'link-out.json' },
          { id: 'below', file: 'linked-directory/quiz.json' },
          { id: 'in', file: 'link-in.json' }
        ]
      });
      assert.deepStrictEqual([...catalog.entries.keys()], ['in']);
      assert.strictEqual(errors.length, 2);
      assert.ok(errors.every((e) => e.includes('inside the catalog')), errors.join('\n'));
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses an oversized file and whatever is not a file', async () => {
    write('huge.json', JSON.stringify({ ...QUIZ, description: 'x'.repeat(1024 * 1024) }));
    const { catalog, errors } = await load({ quizzes: [{ id: 'huge', file: 'huge.json' }, { id: 'dir', file: 'sub' }] });
    assert.strictEqual(catalog.size, 0);
    assert.match(errors[0], /cannot read huge\.json: larger than 1 MB -- skipped\.$/);
    assert.match(errors[1], /cannot read sub: not an ordinary file -- skipped\.$/);
  });

  it('treats a missing catalog as "practice is off", not as an error', async () => {
    const result = await loadPracticeCatalog(join(dir, 'does-not-exist.json'));
    assert.strictEqual(result.missing, true);
    assert.deepStrictEqual(result.errors, []);
    assert.strictEqual(result.catalog.size, 0);
  });

  it('reports an unreadable catalog and offers nothing', async () => {
    const result = await load('{ nope');
    assert.strictEqual(result.missing, false);
    assert.strictEqual(result.unreadable, true);
    assert.strictEqual(result.catalog.size, 0);
    assert.strictEqual(result.errors.length, 1);
  });

  it('names the file, line and column of a JSON syntax error, with the offending line', async () => {
    write('trailing-comma.json', '{\n  "title": "T",\n  "questions": [\n    1,\n  ]\n}\n');
    const { errors } = await load({ quizzes: [{ id: 'tc', file: 'trailing-comma.json' }] });
    assert.strictEqual(errors.length, 1);
    assert.strictEqual(errors[0], [
      'entry 1 ("tc"): cannot read trailing-comma.json -- skipped.',
      '    invalid JSON at line 4, column 6: trailing comma before "]"',
      '      4 |     1,',
      '        |      ^'
    ].join('\n'));
  });

  it('names the line of each reason a quiz is invalid', async () => {
    write('invalid-lines.json', '{\n  "questions": [\n    { "type": "estimation", "text": "?" }\n  ]\n}\n');
    const { errors } = await load({ quizzes: [{ id: 'il', file: 'invalid-lines.json' }] });
    assert.deepStrictEqual(errors, [[
      'entry 1 ("il"): the quiz is invalid -- skipped.',
      '    line 3: question 1: correctAnswer must be a finite number.',
      '      3 |     { "type": "estimation", "text": "?" }',
      '        |     ^'
    ].join('\n')]);
  });

  it('points into the catalog itself when it is the file that is broken', async () => {
    const { errors } = await load('{\n  "quizzes": [\n    { "id": "a" "file": "quiz.json" }\n  ]\n}');
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /^cannot read the catalog\n    invalid JSON at line 3, column 16: missing "," after this value\n/);
  });

  it('looks up only string ids', async () => {
    const { catalog } = await buildPracticeCatalog({ quizzes: [{ id: 'q', file: 'x' }] }, () => QUIZ);
    assert.ok(catalog.get('q'));
    assert.strictEqual(catalog.get(['q']), undefined);
    assert.strictEqual(catalog.get({ toString: () => 'q' }), undefined);
    assert.strictEqual(emptyPracticeCatalog().get('q'), undefined);
  });

  describe('with other catalogs included', () => {
    before(() => {
      mkdirSync(join(dir, 'math'));
      mkdirSync(join(dir, 'nets'));
      write('math/quiz.json', { ...QUIZ, title: 'Math' });
      write('nets/quiz.json', { ...QUIZ, title: 'Nets' });
      write('math/catalog.json', { quizzes: [{ id: 'sets', file: 'quiz.json' }, { id: 'own', file: 'quiz.json' }] });
      write('nets/catalog.json', { quizzes: [{ id: 'tcp', category: 'Networks', file: 'quiz.json' }] });
    });

    it('lists its own quizzes first, then theirs in the order of "include"', async () => {
      const { catalog, errors, files } = await load({
        include: ['nets/catalog.json', 'math/catalog.json'], quizzes: [{ id: 'first', file: 'quiz.json' }]
      });
      assert.deepStrictEqual(errors, []);
      assert.deepStrictEqual(catalog.publicList().map(({ id, title }) => [id, title]),
        [['first', 'Catalog Quiz'], ['tcp', 'Nets'], ['sets', 'Math'], ['own', 'Math']]);
      assert.deepStrictEqual(files.sort(), [
        'math/catalog.json', 'math/quiz.json', 'nets/catalog.json', 'nets/quiz.json', 'practice.json', 'quiz.json'
      ]);
    });

    it('needs no quizzes of its own', async () => {
      const { catalog } = await load({ include: ['nets/catalog.json'] });
      assert.deepStrictEqual([...catalog.entries.keys()], ['tcp']);
    });

    it('names the catalog an entry is from, and counts ids across all of them', async () => {
      const { catalog, errors } = await load({
        quizzes: [{ id: 'own', file: 'quiz.json' }], include: ['math/catalog.json']
      });
      assert.deepStrictEqual([...catalog.entries.keys()], ['own', 'sets']);
      assert.deepStrictEqual(errors,
        ['math/catalog.json, entry 2 ("own"): id is already used by an earlier entry -- skipped.']);
    });

    it('confines the quizzes of an included catalog to its own directory', async () => {
      write('math/greedy.json', { quizzes: [{ id: 'theirs', file: '../nets/quiz.json' }] });
      const { catalog, errors } = await load({ include: ['math/greedy.json'] });
      assert.strictEqual(catalog.size, 0);
      assert.match(errors[0], /^math\/greedy\.json, entry 1 \("theirs"\): .*inside the catalog/);
    });

    it('loses only the quizzes of a catalog it cannot use', async () => {
      write('math/broken.json', '{\n  "quizzes": [,]\n}');
      write('math/list.json', []);
      const { catalog, errors, unreadable } = await load({
        include: ['math/broken.json', 'math/list.json', 'gone.json', '../out.json', 7, 'nets/catalog.json']
      });
      assert.deepStrictEqual([...catalog.entries.keys()], ['tcp']);
      assert.strictEqual(unreadable, false);
      assert.strictEqual(errors.length, 5);
      assert.match(errors[0], /^cannot read math\/broken\.json\n    invalid JSON at line 2/);
      assert.match(errors[1], /^math\/list\.json: must be a JSON object with a "quizzes" array/);
      assert.match(errors[2], /^cannot read gone\.json: ENOENT/);
      assert.match(errors[3], /^cannot read \.\.\/out\.json: the file must be inside/);
      assert.match(errors[4], /^include 5: must be a path/);
    });

    it('ignores what only the main catalog may set', async () => {
      write('nets/nested.json', { include: ['catalog.json'], resultsSeconds: 5, quizzes: [{ id: 'n', file: 'quiz.json' }] });
      const { catalog, errors } = await load({ include: ['nets/nested.json'] });
      assert.deepStrictEqual([...catalog.entries.keys()], ['n']);
      assert.strictEqual(catalog.resultsMs, DEFAULT_RESULTS_SECONDS * 1000);
      assert.deepStrictEqual(errors, ['include', 'resultsSeconds'].map((property) =>
        `nets/nested.json: "${property}" only works in the main catalog; ignored here.`));
    });

    it('loads only the first 100 of them, and says so', async () => {
      const { errors } = await load({ include: Array(101).fill(7) });
      assert.strictEqual(errors[0], 'only the first 100 of 101 included catalogs are loaded.');
      assert.strictEqual(errors.length, 1 + 100);
    });

    it('includes nothing when it was not loaded from a file', async () => {
      const { errors } = await buildPracticeCatalog({ include: ['a.json'] }, () => QUIZ);
      assert.deepStrictEqual(errors, ['cannot read a.json: this catalog cannot include others']);
    });
  });

  describe('with metadata to find a quiz by', () => {
    /** The listed quizzes, without what every entry has. */
    const listed = (catalog) => catalog.publicList().map(
      ({ category, lecturer, lecture, unit, keywords, language }) =>
        ({ category, lecturer, lecture, unit, keywords, language })
    );

    it('lists one lecturer or lecture and several alike, tidied and without repetitions', async () => {
      const { catalog, errors, warnings } = await load({
        quizzes: [
          { id: 'a', file: 'quiz.json', category: ' Programming ', lecturer: 'Prof. Dr.  Ada Lovelace ',
            lecture: ['Programming 1', 'Programming 2', 'Programming 1 '], unit: 'Arrays',
            keywords: ['Java', 'loops'], language: 'en' },
          { id: 'b', file: 'quiz.json', lecturer: ['Ada Lovelace', 'Alan Turing'], keywords: 'one' }
        ]
      });
      assert.deepStrictEqual(errors, []);
      assert.deepStrictEqual(listed(catalog), [
        { category: 'Programming', lecturer: ['Prof. Dr. Ada Lovelace'], lecture: ['Programming 1', 'Programming 2'],
          unit: 'Arrays', keywords: ['Java', 'loops'], language: 'en' },
        { ...NO_METADATA, category: null, lecturer: ['Ada Lovelace', 'Alan Turing'], keywords: ['one'] }
      ]);
      assert.strictEqual(warnings.length, 1, '"Ada Lovelace" without the titles');
    });

    it('skips an entry whose metadata makes no sense, and says which', async () => {
      const wrong = [
        { lecturer: 7 }, { lecturer: ['Ada', ''] }, { lecture: 'x'.repeat(151) }, { unit: ['a'] },
        { keywords: Array(21).fill('k') }, { language: 'German' }, { language: 7 }, { unit: ' ', language: 'x' }
      ];
      const { catalog, errors } = await load({
        quizzes: wrong.map((metadata, i) => ({ id: `q${i}`, file: 'quiz.json', ...metadata }))
      });
      assert.strictEqual(catalog.size, 0);
      assert.deepStrictEqual(errors.map((e) => /: (\w+) must be/.exec(e)[1]),
        ['lecturer', 'lecturer', 'lecture', 'unit', 'keywords', 'language', 'language', 'unit']);
    });

    it('takes what an entry leaves out from the defaults of its own catalog', async () => {
      mkdirSync(join(dir, 'defaults'));
      write('defaults/quiz.json', QUIZ);
      write('defaults/catalog.json', {
        defaults: { category: 'Programming', lecturer: 'Ada Lovelace', lecture: ['P1', 'P2'], language: 'en' },
        quizzes: [
          { id: 'all', file: 'quiz.json' },
          { id: 'some', file: 'quiz.json', lecture: 'P3', language: 'de' },
          { id: 'none', file: 'quiz.json', category: null, lecturer: null, lecture: null, language: null }
        ]
      });
      const { catalog, errors, warnings } = await load({
        quizzes: [{ id: 'main', file: 'quiz.json' }], include: ['defaults/catalog.json']
      });
      assert.deepStrictEqual([errors, warnings], [[], []]);
      const nothing = { ...NO_METADATA, category: null };
      const all = { ...nothing, category: 'Programming', lecturer: ['Ada Lovelace'], lecture: ['P1', 'P2'], language: 'en' };
      assert.deepStrictEqual(listed(catalog), [nothing, all, { ...all, lecture: ['P3'], language: 'de' }, nothing]);
    });

    it('reports a default that makes no sense once, and does without it', async () => {
      const quizzes = [{ id: 'a', file: 'quiz.json' }, { id: 'b', file: 'quiz.json' }];
      const { catalog, errors, warnings } = await load({ defaults: { language: 'English', unit: 'Arrays' }, quizzes });
      assert.strictEqual(catalog.size, 2);
      assert.deepStrictEqual(errors,
        ['defaults: language must be a two-letter language code such as "en" or "de"; ignored.']);
      assert.deepStrictEqual(warnings, ['defaults: unknown property "unit".']);
      assert.deepStrictEqual((await load({ defaults: 'en', quizzes })).errors, ['defaults must be a JSON object; ignored.']);
    });

    it('warns about properties that do nothing', async () => {
      write('math/typos.json', {
        $schema: 'x', '//': 'a note', title: 'Math', quizzes: [{ id: 'q', file: 'quiz.json', tags: ['a'], level: 1 }]
      });
      const { warnings, ignored } = await load({ include: ['math/typos.json'] });
      assert.deepStrictEqual(ignored, warnings);
      assert.deepStrictEqual(warnings, [
        'math/typos.json: unknown property "title".',
        'math/typos.json, entry 1 ("q"): unknown property "tags"; did you mean "keywords"?',
        'math/typos.json, entry 1 ("q"): unknown property "level".'
      ]);
    });

    it('warns once about a second spelling of the same name', async () => {
      const { warnings } = await load({
        quizzes: [
          { category: 'IT Security', lecture: 'Web-Programmierung', lecturer: 'Prof. Dr. Ada Lovelace' },
          { category: 'IT-Security', lecture: 'Webprogrammierung', lecturer: 'Ada Lovelace' },
          { category: 'IT-Security', lecture: 'Web-Engineering', lecturer: 'Dr. Bob Lovelace' },
          { lecturer: 'A. Lovelace' }, { lecturer: 'B. Lovelace' }
        ].map((entry, i) => ({ id: `q${i}`, file: 'quiz.json', ...entry }))
      });
      assert.deepStrictEqual(warnings.map((w) => w.split('; ')[0]), [
        'entry 2 ("q1"): category "IT-Security" is also written "IT Security"',
        'entry 2 ("q1"): lecturer "Ada Lovelace" is also written "Prof. Dr. Ada Lovelace"',
        'entry 2 ("q1"): lecture "Webprogrammierung" is also written "Web-Programmierung"'
      ]);
    });
  });

  it('knows the commit it was copied from, if one is noted', async () => {
    const commit = '47a7a5df9e9d492844d6daf7e52f140dc49fa96a';
    const versionWith = async (note) => {
      write('.commit', note);
      return (await load({ quizzes: [] })).catalog.version;
    };
    assert.strictEqual((await load({ quizzes: [] })).catalog.version, null);
    assert.strictEqual(await versionWith(`${commit}\n`), commit);
    assert.strictEqual(await versionWith(commit), commit);
    assert.strictEqual(await versionWith('<b>not a commit</b>'), null);
    rmSync(join(dir, '.commit'));
  });

  it('has a fingerprint that changes with the file and with where a link leads', () => {
    for (const release of ['one', 'two']) {
      mkdirSync(join(dir, release));
      write(`${release}/practice.json`, { quizzes: [] });
      utimesSync(join(dir, release, 'practice.json'), 1000, 1000);
    }
    symlinkSync('one', join(dir, 'current'));
    const path = join(dir, 'current', 'practice.json');
    const first = practiceCatalogFingerprint(path);
    assert.strictEqual(practiceCatalogFingerprint(path), first);

    symlinkSync('two', join(dir, 'next'));
    renameSync(join(dir, 'next'), join(dir, 'current'));
    const second = practiceCatalogFingerprint(path);
    assert.notStrictEqual(second, first);

    utimesSync(path, 2000, 2000);
    assert.notStrictEqual(practiceCatalogFingerprint(path), second);
    assert.strictEqual(practiceCatalogFingerprint(join(dir, 'nowhere.json')), null);
  });
});
