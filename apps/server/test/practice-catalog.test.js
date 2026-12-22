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
  DEFAULT_PRACTICE_CATALOG_PATH,
  DEFAULT_RESULTS_SECONDS
} from '../src/practice-catalog.js';

const QUIZ = {
  title: 'Catalog Quiz',
  secret: 'not-for-practice',
  questions: [
    { type: 'multiple-choice', text: 'Pick <b>one</b>', options: ['A', 'B'], correctIndices: [0], timeLimit: 20 },
    { type: 'estimation', text: 'How many?', correctAnswer: 42 }
  ]
};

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

  it('loads entries in file order, with category, description and counts', async () => {
    const { catalog, errors } = await load({
      quizzes: [
        { id: 'b', category: 'Security', file: 'quiz.json', description: 'Second' },
        { id: 'a', file: 'sub/nested.json' }
      ]
    });
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(catalog.publicList(), [
      { id: 'b', category: 'Security', title: 'Catalog Quiz', description: 'Second', questionCount: 2 },
      { id: 'a', category: null, title: 'Nested', description: null, questionCount: 2 }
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
    assert.strictEqual(errors[0], 'only the first 500 of 501 quizzes are loaded.');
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

  it('ships an example catalog in which every quiz loads', async () => {
    const { catalog, errors, missing } = await loadPracticeCatalog(DEFAULT_PRACTICE_CATALOG_PATH);
    assert.strictEqual(missing, false);
    assert.deepStrictEqual(errors, []);
    assert.ok(catalog.size > 0);
  });
});
