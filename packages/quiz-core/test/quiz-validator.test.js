import { describe, it } from 'node:test';
import assert from 'node:assert';
import { validateQuiz, QUIZ_LIMITS, quizMessagePath, locateQuizMessages } from '../src/quiz-validator.js';

const quizWith = (question) => ({
  title: 'Test',
  questions: [{ type: 'short-answer', text: 'Which concept?', ...question }]
});

describe('validateQuiz: short-answer questions', () => {
  it('accepts a question with optional parts and literal brackets', () => {
    const result = validateQuiz(quizWith({
      acceptedAnswers: ['Overloading [of Methods]', 'Überladen [von Methoden]', 'int\\[\\]'],
      match: 'strict',
      timeLimit: 40
    }));
    assert.deepStrictEqual(result, { valid: true, errors: [], warnings: [] });
  });

  it('requires a non-empty array of strings', () => {
    assert.match(validateQuiz(quizWith({})).errors[0], /acceptedAnswers must be an array/);
    assert.match(validateQuiz(quizWith({ acceptedAnswers: 'Overloading' })).errors[0], /must be an array/);
    assert.match(validateQuiz(quizWith({ acceptedAnswers: [] })).errors[0], /acceptedAnswers is empty/);
    assert.match(
      validateQuiz(quizWith({ acceptedAnswers: ['ok', 7] })).errors[0],
      /question 1, accepted answer 2: must be a string/
    );
  });

  it('names the answer whose brackets are malformed', () => {
    const { valid, errors } = validateQuiz(quizWith({ acceptedAnswers: ['ok', 'int[]', 'a [b'] }));
    assert.strictEqual(valid, false);
    assert.strictEqual(errors.length, 2);
    assert.match(errors[0], /accepted answer 2 "int\[\]" has an empty optional part/);
    assert.match(errors[1], /accepted answer 3 "a \[b" has a "\["/);
  });

  it('accepts an optional space between two characters, and names one that changes nothing', () => {
    assert.deepStrictEqual(validateQuiz(quizWith({ acceptedAnswers: ['div[ ]>[ ]span'], match: 'exact' })).errors, []);
    assert.match(
      validateQuiz(quizWith({ acceptedAnswers: ['ok', 'int[ ] a'] })).errors[0],
      /accepted answer 2 "int\[ \] a" has an optional space .* \(write \\\[ \\\] for literal brackets\)/
    );
  });

  it('rejects an answer that is nothing but optional parts', () => {
    assert.match(validateQuiz(quizWith({ acceptedAnswers: ['[Overloading]'] })).errors[0], /is empty/);
  });

  it('bounds the number and length of answers, and what they expand to', () => {
    const many = Array.from({ length: QUIZ_LIMITS.maxAcceptedAnswers + 1 }, (_, i) => `answer ${i}`);
    assert.match(validateQuiz(quizWith({ acceptedAnswers: many })).errors[0], /more than the limit of 50/);

    const long = 'x'.repeat(QUIZ_LIMITS.maxAcceptedAnswerLength + 1);
    assert.match(validateQuiz(quizWith({ acceptedAnswers: [long] })).errors[0], /longer than 200 characters/);

    // 17 answers with 4 optional parts each: 17 * 16 = 272 spellings.
    const branching = Array.from({ length: 17 }, (_, i) => `t${i}[ a][ b][ c][ d]`);
    assert.match(validateQuiz(quizWith({ acceptedAnswers: branching })).errors[0], /expand to 272 spellings/);
  });

  it('takes match only as one of the three modes', () => {
    for (const match of ['fuzzy', 'strict', 'exact']) {
      assert.deepStrictEqual(validateQuiz(quizWith({ acceptedAnswers: ['x'], match })).errors, [], match);
    }
    assert.match(
      validateQuiz(quizWith({ acceptedAnswers: ['x'], match: 'Exact' })).errors[0],
      /match must be one of "fuzzy", "strict", "exact"/
    );
  });

  it('refuses a leftover fuzzy, which would otherwise be ignored silently', () => {
    for (const fuzzy of [false, true]) {
      assert.match(
        validateQuiz(quizWith({ acceptedAnswers: ['x'], fuzzy })).errors[0],
        /fuzzy was replaced by match: write "match": "strict"/
      );
    }
  });

  it('takes ignoreSpacesAround as a short list of symbols', () => {
    assert.deepStrictEqual(
      validateQuiz(quizWith({ acceptedAnswers: ['a[i] = 1'], ignoreSpacesAround: '[]=' })).errors, []);
    for (const [ignoreSpacesAround, error] of [
      [true, /ignoreSpacesAround must be a string of the symbols/],
      ['', /ignoreSpacesAround must be a string of the symbols/],
      ['<>'.repeat(17), /ignoreSpacesAround lists more than 32 symbols/],
      ['=a', /ignoreSpacesAround may only list symbols, no letters, digits or spaces/],
      ['= +', /ignoreSpacesAround may only list symbols/],
      ['1', /ignoreSpacesAround may only list symbols/]
    ]) {
      assert.match(validateQuiz(quizWith({ acceptedAnswers: ['x'], ignoreSpacesAround })).errors[0], error);
    }
  });

  it('refuses ignoreSpacesAround on a question that is not a short answer', () => {
    const quiz = { title: 'T', questions: [
      { type: 'ordering', text: 'Q', options: ['a', 'b'], ignoreSpacesAround: '>' }
    ] };
    assert.match(validateQuiz(quiz).errors[0], /ignoreSpacesAround only applies to short-answer questions/);
  });

  it('refuses match on a question that is not a short answer', () => {
    const quiz = { title: 'T', questions: [
      { type: 'multiple-choice', text: 'Q', options: ['a', 'b'], correctIndices: [0], match: 'exact' }
    ] };
    assert.match(validateQuiz(quiz).errors[0], /match only applies to short-answer questions/);
  });

  it('accepts an answer made of symbols only in exact mode, and says so otherwise', () => {
    assert.deepStrictEqual(validateQuiz(quizWith({ acceptedAnswers: ['//'], match: 'exact' })).errors, []);
    for (const match of [undefined, 'strict']) {
      assert.match(
        validateQuiz(quizWith({ acceptedAnswers: ['//'], match })).errors[0],
        /accepted answer 1 "\/\/" is empty once .* use "match": "exact" for answers made of symbols/
      );
    }
  });

  it('lists short-answer among the question types', () => {
    const { errors } = validateQuiz({ questions: [{ type: 'free-text', text: 'x' }] });
    assert.match(errors[0], /multiple-choice, estimation, short-answer, ordering/);
  });
});

describe('validateQuiz: ordering questions', () => {
  const orderingWith = (question) => ({
    title: 'Test',
    questions: [{ type: 'ordering', text: 'Order by value (ascending).', ...question }]
  });

  it('accepts 2 to 10 distinct items, markup and code included', () => {
    assert.deepStrictEqual(
      validateQuiz(orderingWith({ options: ['<code>7</code>', '<code>0xB</code>', '<code>0x12</code>'], timeLimit: 30 })),
      { valid: true, errors: [], warnings: [] }
    );
    assert.strictEqual(validateQuiz(orderingWith({ options: ['a', 'b'] })).valid, true);
    const ten = Array.from({ length: QUIZ_LIMITS.maxOrderingItems }, (_, i) => `item ${i}`);
    assert.strictEqual(validateQuiz(orderingWith({ options: ten })).valid, true);
  });

  it('requires an array of at least two and at most ten strings', () => {
    assert.match(validateQuiz(orderingWith({})).errors[0], /options must be an array, listing the items in the correct order/);
    assert.match(validateQuiz(orderingWith({ options: ['only'] })).errors[0], /needs at least 2 options to order/);
    const eleven = Array.from({ length: QUIZ_LIMITS.maxOrderingItems + 1 }, (_, i) => `item ${i}`);
    assert.match(validateQuiz(orderingWith({ options: eleven })).errors[0], /11 options, more than the limit of 10/);
    assert.match(validateQuiz(orderingWith({ options: ['a', 7] })).errors[0], /option 2: must be a string/);
    assert.match(
      validateQuiz(orderingWith({ options: ['a', 'x'.repeat(QUIZ_LIMITS.maxOptionLength + 1)] })).errors[0],
      /option 2: is longer than/
    );
  });

  it('refuses two items that look the same, since nobody could tell their order', () => {
    assert.match(
      validateQuiz(orderingWith({ options: ['<code>int</code>', 'long', ' <code>int</code> '] })).errors[0],
      /option 3: is the same as option 1/
    );
  });

  it('refuses correctIndices, which would suggest it says what is right', () => {
    assert.match(
      validateQuiz(orderingWith({ options: ['a', 'b'], correctIndices: [1, 0] })).errors[0],
      /correctIndices does not apply to ordering questions; list the options in the correct order instead/
    );
  });

  it('refuses match, like every type but short-answer', () => {
    assert.match(
      validateQuiz(orderingWith({ options: ['a', 'b'], match: 'exact' })).errors[0],
      /match only applies to short-answer questions/
    );
  });
});

describe('validateQuiz: quiz options', () => {
  const quizWithOptions = (options, questions) => ({
    title: 'Test',
    ...options,
    questions: questions || [{ type: 'multiple-choice', text: 'Q', options: ['A', 'B'], correctIndices: [0] }]
  });
  const errorsOf = (options) => validateQuiz(quizWithOptions(options)).errors;

  it('accepts every value of recordResults, leaderboard and showCorrectAnswers', () => {
    for (const recordResults of ['none', 'named', 'all']) {
      for (const leaderboard of ['complete', 'rank-only', 'none']) {
        for (const showCorrectAnswers of [true, false]) {
          assert.deepStrictEqual(
            validateQuiz(quizWithOptions({ recordResults, leaderboard, showCorrectAnswers })),
            { valid: true, errors: [], warnings: [] }
          );
        }
      }
    }
  });

  it('refuses anything else, by name', () => {
    assert.match(errorsOf({ recordResults: true })[0], /^recordResults must be one of "none", "named", "all"\./);
    assert.match(errorsOf({ recordResults: 'everything' })[0], /^recordResults must be one of/);
    assert.match(errorsOf({ leaderboard: false })[0], /^leaderboard must be one of "complete", "rank-only", "none"\./);
    assert.match(errorsOf({ leaderboard: 'rank' })[0], /^leaderboard must be one of/);
    // A string must not switch on something that shows answers.
    assert.match(errorsOf({ showCorrectAnswers: 'false' })[0], /^showCorrectAnswers must be true or false\./);
  });

  it('refuses the key recordResults replaced, and says what to write', () => {
    for (const value of [true, false]) {
      const { valid, errors } = validateQuiz(quizWithOptions({ recordNamedResults: value }));
      assert.strictEqual(valid, false);
      assert.match(errors[0], /^recordNamedResults was replaced by recordResults: write "recordResults": "named"/);
    }
    assert.deepStrictEqual(quizMessagePath(errorsOf({ recordNamedResults: true })[0]), ['recordNamedResults']);
  });

  it('refuses an option written in another case, which would otherwise be ignored silently', () => {
    assert.match(errorsOf({ leaderBoard: 'none' })[0], /^leaderBoard is not an option of a quiz; write it as leaderboard\./);
    assert.match(errorsOf({ recordresults: 'all' })[0], /write it as recordResults/);
    assert.match(errorsOf({ ShowCorrectAnswers: true })[0], /write it as showCorrectAnswers/);
    // Any other unknown key is none of the validator's business.
    assert.strictEqual(validateQuiz(quizWithOptions({ author: 'me', leaderboards: 'none' })).valid, true);
  });

  const mixed = [
    { type: 'multiple-choice', text: 'Q1', options: ['A', 'B'], correctIndices: [0] },
    { type: 'estimation', text: 'Q2', correctAnswer: 42 },
    { type: 'estimation', text: 'Q3', correctAnswer: 7 }
  ];
  const BANDS = [{ within: 5, points: 100 }, { within: 10, points: 50 }];

  it('refuses every estimation question without bands in a quiz that records all answers, and says why', () => {
    const result = validateQuiz(quizWithOptions({ recordResults: 'all' }, mixed));
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.errors.length, 2);
    assert.match(result.errors[0], /^question 2: an estimation question in a quiz that records all answers/);
    assert.match(result.errors[0], /"recordResults": "all"/);
    assert.match(result.errors[0], /needs bands/);
    assert.match(result.errors[0], /depend on this answer alone/);
    assert.match(result.errors[0], /"bands": \[\{"within": 5, "points": 100\}/);
    assert.match(result.errors[1], /^question 3: /);

    const banded = mixed.map((q) => (q.type === 'estimation' ? { ...q, bands: BANDS } : q));
    assert.deepStrictEqual(validateQuiz(quizWithOptions({ recordResults: 'all' }, banded)),
      { valid: true, errors: [], warnings: [] });
  });

  it('lets other quizzes rank estimates without bands, as before', () => {
    for (const recordResults of [undefined, 'none', 'named']) {
      assert.deepStrictEqual(validateQuiz(quizWithOptions({ recordResults }, mixed)),
        { valid: true, errors: [], warnings: [] });
    }
  });

  it('points the error at the line of its question', () => {
    const quiz = quizWithOptions({ recordResults: 'all' }, mixed);
    const text = JSON.stringify(quiz, null, 2);
    const [located] = locateQuizMessages(text, validateQuiz(quiz).errors);
    assert.match(located, /^line \d+: question 2: an estimation question/);
  });
});

describe('validateQuiz: estimation bands', () => {
  const estimate = (bands, extra = {}) =>
    ({ title: 'T', questions: [{ type: 'estimation', text: 'How many?', correctAnswer: 84, bands, ...extra }] });
  const errorsOf = (bands, extra) => validateQuiz(estimate(bands, extra)).errors;

  it('accepts one to five bands with rising percentages and points that never rise', () => {
    assert.deepStrictEqual(errorsOf([{ within: 10, points: 100 }]), []);
    assert.deepStrictEqual(errorsOf([{ within: 0.001, points: 100 }, { within: 12.345, points: 50 }]), []);
    assert.deepStrictEqual(errorsOf([
      { within: 0.5, points: 100 }, { within: 1, points: 100 }, { within: 5, points: 50 },
      { within: 50, points: 10 }, { within: 1000, points: 0 }
    ]), []);
  });

  it('refuses anything but a list of one to five bands', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ within: i + 1, points: 100 - i }));
    for (const bands of [[], six, 'tight', { within: 5, points: 100 }, null]) {
      assert.match(errorsOf(bands)[0], /^question 1: bands must be a list of 1 to 5 bands, such as "bands": \[/,
        JSON.stringify(bands));
    }
  });

  it('refuses a band that is not an object, or whose numbers are out of range', () => {
    assert.deepStrictEqual(errorsOf([5]), ['question 1, band 1: must be an object such as {"within": 10, "points": 100}.']);
    // Narrower than 0.001 %, or finer than that, the join page could not show
    // the band the estimate is scored by.
    for (const within of [0, -5, 1001, '5', NaN, undefined, 0.0009, 0.0004, 1.2345, 1000.5e-4]) {
      assert.deepStrictEqual(errorsOf([{ within, points: 100 }]),
        ['question 1, band 1: within must be a percentage from 0.001 to 1000, with at most 3 decimals.'], String(within));
    }
    for (const points of [-1, 101, 50.5, '100', undefined]) {
      assert.deepStrictEqual(errorsOf([{ within: 5, points }]),
        ['question 1, band 1: points must be a whole number from 0 to 100.'], String(points));
    }
  });

  it('refuses percentages that do not rise and points that do', () => {
    assert.deepStrictEqual(errorsOf([{ within: 10, points: 100 }, { within: 10, points: 50 }]),
      ['question 1, band 2: within must be larger than in band 1.']);
    assert.deepStrictEqual(errorsOf([{ within: 10, points: 100 }, { within: 20, points: 50 }, { within: 30, points: 60 }]),
      ['question 1, band 3: points must not be more than in band 2.']);
    // A broken band is reported on its own, not again as out of order.
    assert.deepStrictEqual(errorsOf([{ within: 'x', points: 'y' }, { within: 5, points: 100 }]), [
      'question 1, band 1: within must be a percentage from 0.001 to 1000, with at most 3 decimals.',
      'question 1, band 1: points must be a whole number from 0 to 100.'
    ]);
    assert.deepStrictEqual(errorsOf(['x', { within: 5, points: 100 }]),
      ['question 1, band 1: must be an object such as {"within": 10, "points": 100}.']);
  });

  it('refuses a first band that gives less than full points', () => {
    // Otherwise the best estimate would count as wrong in the practice summary
    // and statistics, and a quiz could not reach its maximum score.
    for (const points of [0, 50, 99]) {
      assert.deepStrictEqual(errorsOf([{ within: 5, points }, { within: 10, points: 0 }]), [
        'question 1, band 1: points must be 100, so that the closest estimates get full points, ' +
        'as a right answer to any other question does.'
      ], String(points));
    }
  });

  it('refuses bands around a correct answer of 0, which has no percentage', () => {
    assert.deepStrictEqual(errorsOf([{ within: 10, points: 100 }], { correctAnswer: 0 }),
      ['question 1: bands need a correctAnswer other than 0, since they are a percentage of it.']);
  });

  it('refuses bands on other question types', () => {
    const quiz = { title: 'T', questions: [
      { type: 'multiple-choice', text: 'Q', options: ['A', 'B'], correctIndices: [0], bands: [] },
      { type: 'short-answer', text: 'Q', acceptedAnswers: ['x'], bands: [] },
      { type: 'ordering', text: 'Q', options: ['a', 'b'], bands: [] }
    ] };
    assert.deepStrictEqual(validateQuiz(quiz).errors, [1, 2, 3].map((n) =>
      `question ${n}: bands only apply to estimation questions.`));
  });
});

describe('locateQuizMessages', () => {
  it('reads the part of the quiz a message is about', () => {
    assert.deepStrictEqual(quizMessagePath('question 21: acceptedAnswers must be an array of strings.'),
      ['questions', 20, 'acceptedAnswers']);
    assert.deepStrictEqual(quizMessagePath('question 3, option 2: must be a string.'), ['questions', 2, 'options', 1]);
    assert.deepStrictEqual(quizMessagePath('question 1, accepted answer 4 "//" is empty ...'),
      ['questions', 0, 'acceptedAnswers', 3]);
    assert.deepStrictEqual(quizMessagePath('question 2: needs at least two options.'), ['questions', 1, 'needs']);
    assert.deepStrictEqual(quizMessagePath('title must be a string.'), ['title']);
  });

  it('names the line of each problem and shows it, using the quiz validateQuiz rejected', () => {
    const text = [
      '{',
      '  "title": 7,',
      '  "questions": [',
      '    { "type": "estimation", "text": "?", "correctAnswer": 1 },',
      '    {',
      '      "type": "short-answer",',
      '      "text": "?",',
      '      "acceptedAnswers": "oops"',
      '    },',
      '    { "type": "multiple-choice", "text": "?", "correctIndices": [0],',
      '      "options": ["a", 2] },',
      '    { "type": "estimation", "text": "?" }',
      '  ]',
      '}'
    ].join('\n');
    const { errors } = validateQuiz(JSON.parse(text));
    assert.deepStrictEqual(locateQuizMessages(text, errors), [
      'line 2: title must be a string.\n  2 |   "title": 7,\n    |   ^',
      'line 8: question 2: acceptedAnswers must be an array of strings.\n' +
        '  8 |       "acceptedAnswers": "oops"\n    |       ^',
      'line 11: question 3, option 2: must be a string.\n' +
        '  11 |       "options": ["a", 2] },\n' +
        '     |                        ^',
      // The property is missing, so the message points at the question it is missing from.
      'line 12: question 4: correctAnswer must be a finite number.\n' +
        '  12 |     { "type": "estimation", "text": "?" }\n     |     ^'
    ]);
  });

  it('leaves a message alone when the text does not parse', () => {
    assert.deepStrictEqual(locateQuizMessages('{', ['question 1: odd.']), ['question 1: odd.']);
  });
});

describe('validateQuiz: lengths', () => {
  const mcQuiz = (overrides = {}, question = {}) => ({
    title: 'T',
    ...overrides,
    questions: [{ type: 'multiple-choice', text: 'Pick', options: ['A', 'B'], correctIndices: [0], ...question }]
  });

  it('accepts each text at its limit and refuses it one character longer', () => {
    const { maxTitleLength, maxTextLength, maxOptionLength } = QUIZ_LIMITS;
    assert.strictEqual(validateQuiz(mcQuiz({ title: 'x'.repeat(maxTitleLength) })).valid, true);
    assert.deepStrictEqual(validateQuiz(mcQuiz({ title: 'x'.repeat(maxTitleLength + 1) })).errors,
      [`title is longer than ${maxTitleLength} characters.`]);

    assert.strictEqual(validateQuiz(mcQuiz({}, { text: 'x'.repeat(maxTextLength) })).valid, true);
    assert.deepStrictEqual(validateQuiz(mcQuiz({}, { text: 'x'.repeat(maxTextLength + 1) })).errors,
      [`question 1: text is longer than ${maxTextLength} characters.`]);

    assert.strictEqual(validateQuiz(mcQuiz({}, { options: ['A', 'x'.repeat(maxOptionLength)] })).valid, true);
    assert.deepStrictEqual(validateQuiz(mcQuiz({}, { options: ['A', 'x'.repeat(maxOptionLength + 1)] })).errors,
      [`question 1, option 2: is longer than ${maxOptionLength} characters.`]);
  });
});

describe('validateQuiz: randomOrder', () => {
  const quizWith = (question) => ({ title: 'T', questions: [question] });
  const mc = (randomOrder) =>
    ({ type: 'multiple-choice', text: 'Pick', options: ['1', '2', '4'], correctIndices: [2], randomOrder });

  it('accepts true and false on a multiple-choice question', () => {
    assert.strictEqual(validateQuiz(quizWith(mc(true))).valid, true);
    assert.strictEqual(validateQuiz(quizWith(mc(false))).valid, true);
  });

  it('refuses anything but a boolean: "true" would quietly keep the order as written', () => {
    for (const value of ['true', 'false', 1, 0, null, 'yes']) {
      assert.deepStrictEqual(validateQuiz(quizWith(mc(value))).errors,
        ['question 1: randomOrder must be true or false.'], String(value));
    }
  });

  it('refuses it on an ordering question, whose items are always shuffled', () => {
    const quiz = quizWith({ type: 'ordering', text: 'Order', options: ['a', 'b'], randomOrder: false });
    assert.deepStrictEqual(validateQuiz(quiz).errors,
      ['question 1: randomOrder does not apply to ordering questions; their items are always shuffled.']);
  });

  it('refuses it on the other question types', () => {
    const estimation = quizWith({ type: 'estimation', text: 'How many?', correctAnswer: 3, randomOrder: false });
    const short = quizWith({ type: 'short-answer', text: 'Name it', acceptedAnswers: ['x'], randomOrder: true });
    for (const quiz of [estimation, short]) {
      assert.deepStrictEqual(validateQuiz(quiz).errors,
        ['question 1: randomOrder only applies to multiple-choice questions.']);
    }
  });
});

describe('validateQuiz: exams', () => {
  const mc = (extra = {}) => ({
    type: 'multiple-choice', text: 'Which?', options: ['a', 'b', 'c'], correctIndices: [0], randomOrder: true, ...extra
  });
  const exam = (extra = {}, questions = [mc()]) => ({ title: 'E', mode: 'exam', examMinutes: 45, questions, ...extra });
  const errorsOf = (quiz) => validateQuiz(quiz).errors;

  it('accepts an exam, whose results settings may be left out or say the same', () => {
    assert.deepStrictEqual(validateQuiz(exam()), { valid: true, errors: [], warnings: [] });
    assert.deepStrictEqual(errorsOf(exam({ recordResults: 'all', leaderboard: 'none', showCorrectAnswers: true })), []);
    assert.deepStrictEqual(errorsOf({ mode: 'live', questions: [mc({ timeLimit: 30 })] }), []);
  });

  it('refuses a mode it does not know, and a key written with other capitals', () => {
    for (const mode of ['Exam', 'test', true, null]) {
      assert.match(errorsOf(exam({ mode }))[0], /^mode must be one of "live", "exam"\.$/);
    }
    assert.match(errorsOf({ Mode: 'exam', questions: [mc()] })[0], /write it as mode/);
    assert.match(errorsOf({ mode: 'exam', exam_minutes: 3, ExamMinutes: 45, questions: [mc()] }).join(), /write it as examMinutes/);
  });

  it('needs the time for the whole exam, and only an exam has one', () => {
    for (const examMinutes of [undefined, 0, -5, 1.5, 481, '45', null]) {
      assert.match(errorsOf(exam({ examMinutes }))[0], /^examMinutes must be a whole number from 1 to 480/);
    }
    assert.deepStrictEqual(errorsOf(exam({ examMinutes: 480 })), []);
    assert.match(errorsOf({ examMinutes: 45, questions: [mc()] })[0], /only applies to an exam; add "mode": "exam"/);
  });

  it('refuses settings an exam would not follow', () => {
    assert.match(errorsOf(exam({ recordResults: 'named' }))[0], /recordResults must be "all" in an exam/);
    assert.match(errorsOf(exam({ recordResults: 'everything' }))[0], /must be one of/);
    assert.match(errorsOf(exam({ leaderboard: 'rank-only' }))[0], /leaderboard must be "none" in an exam/);
    assert.match(errorsOf(exam({ leaderboard: 'top' }))[0], /must be one of/);
    assert.match(errorsOf(exam({}, [mc({ timeLimit: 30 })]))[0], /question 1: timeLimit does not apply in an exam/);
    assert.deepStrictEqual(errorsOf(exam({}, [mc({ timeLimit: 0 }), mc({ timeLimit: null })])), []);
  });

  it('refuses a multiple-choice question without shuffled options or without a correct one', () => {
    for (const randomOrder of [undefined, false, 'true']) {
      const errors = errorsOf(exam({}, [mc(), mc({ randomOrder })]));
      assert.strictEqual(errors.length, 1);
      assert.match(errors[0], /question 2: randomOrder must be true .* "all of the above"/);
    }
    assert.match(errorsOf(exam({}, [mc({ correctIndices: [] })]))[0], /question 1: correctIndices is empty; in an exam/);
    assert.deepStrictEqual(errorsOf({ questions: [mc({ correctIndices: [] })] }), [], 'a live quiz may ask such a question');
  });

  it('needs bands on an estimation question', () => {
    const estimate = { type: 'estimation', text: 'How many?', correctAnswer: 7 };
    assert.match(errorsOf(exam({}, [estimate]))[0], /question 1: an estimation question in an exam needs bands/);
    assert.deepStrictEqual(errorsOf(exam({}, [{ ...estimate, bands: [{ within: 5, points: 100 }] }])), []);
  });

  it('accepts a partial order of the questions, and names what is wrong with one', () => {
    const ordered = (...parts) => errorsOf(exam({}, parts.map((part) => mc(part))));
    assert.deepStrictEqual(ordered({ number: 1 }, { number: 2, after: 1 }, { after: [1, 2] }, {}), []);
    assert.deepStrictEqual(ordered({ after: 9 }, { number: 9 }), [], 'after may name a later question');

    for (const number of [0, -1, 1.5, '1', null, 10000]) {
      assert.match(ordered({ number })[0], /question 1: number must be a whole number from 1 to 9999/);
    }
    assert.match(ordered({ number: 4 }, { number: 4 })[0], /question 2: number 4 is already the number of question 1/);
    for (const after of [[], '1', null, [1, 'x'], {}]) {
      assert.match(ordered({ number: 1 }, { after })[0], /question 2: after must be the number of another question/);
    }
    assert.match(ordered({ number: 1 }, { after: [1, 3] })[0], /question 2: after names 3, but no question has "number": 3/);
  });

  it('refuses constraints that no order can meet', () => {
    const errors = errorsOf(exam({}, [mc(), mc({ number: 1, after: 3 }), mc({ number: 2, after: 1 }), mc({ number: 3, after: 2 })]));
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /question 2: after leads back to the question itself \(question 2 after question 4 after question 3 after question 2\)/);
    assert.match(errorsOf(exam({}, [mc({ number: 1, after: 1 })]))[0], /question 1 after question 1/);
    assert.match(errorsOf(exam({}, ['no question', mc({ number: 1, after: 1 })]))[1], /question 2 after question 2/);
  });

  it('leaves number and after alone in a live quiz, where they always were ignored', () => {
    assert.deepStrictEqual(errorsOf({ questions: [mc({ number: 'one', after: 7 })] }), []);
  });
});
