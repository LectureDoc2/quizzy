/**
 * The advice on how a quiz is written, shared by the tools page and
 * `packages/cli/src/validate-quiz.js`.
 *
 * Every check here comes from a quiz that was really written that way, and
 * every one is a warning, never an error. The tests pin down both halves: that
 * the pattern is found, and that a quiz written well does not get told off --
 * advice that cries wolf is advice nobody reads.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { checkAuthoring } from '../src/quiz-authoring-advice.js';
import { validateQuiz } from '../src/quiz-validator.js';

const mc = (text, options, correctIndices, extra = {}) =>
  ({ type: 'multiple-choice', text, options, correctIndices, ...extra });
const short = (text, acceptedAnswers, extra = {}) => ({ type: 'short-answer', text, acceptedAnswers, ...extra });
const estimate = (text, correctAnswer, extra = {}) => ({ type: 'estimation', text, correctAnswer, ...extra });
const order = (text, options, extra = {}) => ({ type: 'ordering', text, options, ...extra });

/** A small quiz with nothing to complain about. */
const goodQuiz = () => ({
  title: 'Good quiz',
  questions: [
    mc('Which modes need an IV?', ['ECB', 'CBC', 'CTR'], [1, 2]),
    mc('What is $\\frac{1}{2} + \\frac{1}{2}$?', ['0', '1', '2'], [1]),
    mc('Which is a block cipher?', ['RSA', 'SHA-256', 'AES'], [2]),
    mc('Which hash is broken?', ['MD5', 'SHA-3', 'BLAKE2'], [0]),
    short('Name the attack.', ['Replay [attack]'], { hint: 'Revisit the slides on protocols.' }),
    estimate('How many rounds does AES-128 have?', 10),
    order('Order by key size.', ['DES', 'AES-128', 'AES-256']),
  ],
});

/** The warnings with their line breaks flattened, since wrapping may split a phrase. */
const flat = (text) => text.replace(/\s+/g, ' ');
const advice = (quiz, source) => checkAuthoring(quiz, source).map(flat);

/** The warnings matching `pattern`. */
const matching = (quiz, pattern, source) => advice(quiz, source).filter((w) => pattern.test(w));

test('a well-written quiz gets no advice', () => {
  const quiz = goodQuiz();
  assert.deepStrictEqual(validateQuiz(quiz).errors, []);
  assert.deepStrictEqual(advice(quiz), []);
});

/* ----------------------------------------------------- lost backslashes */

test('a LaTeX command that lost a backslash to JSON is found, with the fix', () => {
  // What JSON.parse makes of "$\frac{1}{2}$" written with one backslash.
  const quiz = { questions: [mc('What is $\frac{1}{2}$?', ['a', 'b'], [0])] };
  const [warning] = matching(quiz, /invisible character/);
  assert.ok(warning, 'not found');
  assert.match(warning, /question 1: text/);
  assert.match(warning, /␌rac\{1\}\{2\}/, 'the excerpt shows the invisible character');
  assert.match(warning, /\\frac was written with one backslash/);
  assert.match(warning, /Write it with two: \\\\frac\./);
});

test('tabs, carriage returns and line breaks count only inside math', () => {
  const inMath = (text) => matching({ questions: [mc(text, ['a', 'b'], [0])] }, /invisible character/);
  assert.match(inMath('Angle $\theta$?')[0], /\\theta/);
  assert.match(inMath('Is $a \neq b$?')[0], /\\neq/);
  assert.match(inMath('Density \\(\rho\\)?')[0], /\\rho/);
  assert.match(inMath('Twice $\beta$?')[0], /\\beta/);

  // Prose and code may contain them on purpose.
  assert.deepStrictEqual(inMath('First line\nsecond line'), []);
  assert.deepStrictEqual(inMath('Output?\n```java\nif (x) {\n\treturn $a;\n}\n```\nCosts $5.'), []);
  assert.deepStrictEqual(inMath('$$\n\\sum_i x_i\n$$'), []);
});

test('options, hints and the title are checked too, each with its line', () => {
  const quiz = {
    title: 'Angles $\theta$',
    questions: [mc('Which?', ['$x$', '$\frac{1}{x}$'], [0], { hint: 'See $\beta$.' })],
  };
  const source = JSON.stringify(quiz, null, 2);
  const warnings = matching(quiz, /invisible character/, source);
  assert.strictEqual(warnings.length, 3);
  assert.match(warnings[0], /^line 2: title contains/);
  assert.match(warnings[1], /^line \d+: question 1, option 2: the option contains/);
  assert.match(warnings[2], /^line \d+: question 1: hint contains/);
});

/* ----------------------------------------------------------- properties */

test('a misspelt property is named, with the one probably meant', () => {
  const quiz = goodQuiz();
  quiz.descripton = 'A quiz.';
  quiz.questions[0].hints = 'Revisit modes.';
  quiz.questions[1].correctIndex = 1;
  quiz.questions[2].Time_Limit = 30;
  const warnings = advice(quiz);
  assert.ok(warnings.some((w) => /descripton is not a property of a quiz.*Did you mean description\?/s.test(w)));
  assert.ok(warnings.some((w) => /question 1: hints is not a property.*Did you mean hint\?/s.test(w)));
  assert.ok(warnings.some((w) => /question 2: correctIndex .*Did you mean correctIndices\?/s.test(w)));
  assert.ok(warnings.some((w) => /question 3: Time_Limit .*Did you mean timeLimit\?/s.test(w)));
});

test('a property of another question type is called that, not a typo', () => {
  const quiz = goodQuiz();
  quiz.questions[0].acceptedAnswers = ['CBC'];
  quiz.questions[5].options = ['9', '10'];
  const warnings = advice(quiz);
  assert.ok(warnings.some((w) => /question 1: acceptedAnswers belongs to short-answer questions/.test(w)));
  assert.ok(warnings.some((w) => /question 6: options belongs to multiple-choice and ordering/.test(w)));
});

test('ignoreSpacesAround is a property of short-answer questions', () => {
  const quiz = { questions: [
    short('Child combinator?', ['div > span'], { match: 'exact', ignoreSpacesAround: '>' }),
    mc('Which?', ['a', 'b'], [0], { ignoreSpacesAround: '>' })
  ] };
  const warnings = advice(quiz).filter((w) => /ignoreSpacesAround/.test(w));
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /question 2: ignoreSpacesAround belongs to short-answer questions/);
});

test('randomOrder is a property of multiple-choice questions, and its synonyms point to it', () => {
  const quiz = { questions: [
    mc('Which?', ['a', 'b', 'c'], [2], { randomOrder: true }),
    mc('Which?', ['a', 'b'], [0], { shuffle: true }),
    mc('Which?', ['a', 'b'], [0], { randomize: true })
  ] };
  const warnings = advice(quiz).filter((w) => /randomOrder|shuffle|randomize/.test(w));
  assert.strictEqual(warnings.length, 2);
  assert.match(warnings[0], /question 2: shuffle .*Did you mean randomOrder\?/s);
  assert.match(warnings[1], /question 3: randomize .*Did you mean randomOrder\?/s);
});

test('bands is a property of estimation questions, and its synonyms point to it', () => {
  const quiz = { questions: [
    estimate('How many?', 84, { bands: [{ within: 10, points: 100 }] }),
    estimate('How many?', 84, { tolerance: 10 })
  ] };
  const warnings = advice(quiz).filter((w) => /bands|tolerance/.test(w));
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /question 2: tolerance .*Did you mean bands\?/s);
});

test('a property with no likely meaning points to comment', () => {
  const quiz = goodQuiz();
  quiz.questions[0].explanation = 'Because.';
  quiz.questions[1].source = 'Slide 3';
  const warnings = advice(quiz);
  assert.ok(warnings.some((w) => /explanation .*Did you mean comment\?/s.test(w)));
  assert.ok(warnings.some((w) => /source is not a property.*use comment\./s.test(w)));
});

test('a property warning points at its line', () => {
  const quiz = goodQuiz();
  quiz.questions[1].hints = 'x';
  const source = JSON.stringify(quiz, null, 2);
  const [warning] = matching(quiz, /hints/, source);
  const line = source.split('\n').findIndex((text) => text.includes('"hints"')) + 1;
  assert.match(warning, new RegExp(`^line ${line}: question 2: hints`));
});

/* ------------------------------------------------- counts given away */

test('a question that says how many options are correct is found', () => {
  const quiz = goodQuiz();
  quiz.questions[0].text = 'Which two modes need an IV?';
  assert.match(matching(quiz, /how many options/)[0], /question 1: text .*"Which two"/s);
  assert.doesNotMatch(matching(quiz, /how many options/)[0], /Besides/);

  quiz.questions[0].text = 'Welche drei Modi brauchen einen IV?';
  assert.match(matching(quiz, /how many options/)[0], /it says 3, but correctIndices lists 2\./);

  quiz.questions[0].text = 'Which two-factor method is phishing-resistant?';
  assert.deepStrictEqual(matching(quiz, /how many options/), []);
});

test('a "several answers" note on only some questions is found', () => {
  const quiz = goodQuiz();
  quiz.questions[0].text += ' (several answers possible)';
  const [warning] = matching(quiz, /several options can be correct/);
  assert.match(warning, /^Question 1 says .*the other 3 multiple-choice\s+questions do not/s);

  // The same note everywhere gives nothing away.
  for (const question of quiz.questions.filter((q) => q.type === 'multiple-choice')) {
    question.text = question.text.replace(' (several answers possible)', '') + ' (Mehrfachauswahl)';
  }
  assert.deepStrictEqual(matching(quiz, /several options can be correct/), []);
});

test('the questions with the note are listed, and a long list is cut short', () => {
  const two = [mc('One? (several answers possible)', ['a', 'b'], [0]), mc('Two? (several answers possible)', ['a', 'b'], [1]),
    mc('Three?', ['a', 'b'], [0]), mc('Four?', ['a', 'b'], [1])];
  assert.match(matching({ questions: two }, /several options can be correct/)[0],
    /^Questions 1 and 2 say that several options can be correct, but the other 2 multiple-choice\s+questions do not/);

  const noted = Array.from({ length: 9 }, (_, i) => mc(`Question ${i}? (several answers possible)`, ['a', 'b', 'c'], [i % 3]));
  const [warning] = matching({ questions: [...noted, mc('Plain?', ['a', 'b', 'c'], [1])] }, /several options can be correct/);
  assert.match(warning, /^Questions 1, 2, 3, 4, 5, 6, 7, 8, … say that several options can be correct, but the other 1 multiple-choice\s+question does not/);
});

test('the note is recognised in its usual English and German forms', () => {
  for (const note of [
    '(Select all that apply)', 'More than one answer may be correct.', 'Multiple correct answers.',
    '(Mehrfachauswahl)', '(mehrere Antworten möglich)', 'Es können mehrere Antworten richtig sein.',
    'Eine oder mehrere Antworten sind richtig.',
  ]) {
    const quiz = goodQuiz();
    quiz.questions[0].text += ` ${note}`;
    assert.strictEqual(matching(quiz, /several options can be correct/).length, 1, note);
  }
});

/* ------------------------------------------------------------ patterns */

/** Single-answer questions; in the order as written, unless `extra` says otherwise. */
const singles = (positions, optionCount = 3, extra = {}) =>
  positions.map((p, i) => mc(`Question ${i}?`, Array.from({ length: optionCount }, (_, o) => `Option ${o}`), [p], extra));

test('the correct answer nearly always on one position is found', () => {
  const quiz = { questions: [...singles([0, 0, 0, 0, 0]), short('Name it.', ['x'])] };
  const [warning] = matching(quiz, /spread unevenly/);
  assert.match(warning, /^In the 5 multiple-choice questions with one correct option that keep\s+their order/);
  assert.match(warning.replace(/\s+/g, ' '), /option 1: 5×, option 2: 0×, option 3: 0×/);
  assert.match(warning.replace(/\s+/g, ' '), /or add "randomOrder": true to questions whose order does not matter/);
  // Saying so changes nothing: the order as written is the default.
  const kept = { questions: singles([0, 0, 0, 0, 0], 3, { randomOrder: false }) };
  assert.strictEqual(matching(kept, /spread unevenly/).length, 1);
});

test('clustering on the middle positions is found as well', () => {
  // The pattern of a real quiz: 17 of 19 on options 2 and 3.
  const positions = [1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 2, 0, 3];
  assert.strictEqual(matching({ questions: singles(positions, 4) }, /spread unevenly/).length, 1);
});

test('where the correct option stands does not matter when the options are shuffled', () => {
  // Every student sees an order of their own, so the authored one gives nothing away.
  assert.deepStrictEqual(matching({ questions: singles([0, 0, 0, 0, 0], 3, { randomOrder: true }) }, /spread unevenly/), []);
  // Only those that keep their order are counted: four are too few.
  const mixed = [...singles([0, 0, 0, 0]), ...singles([0, 0, 0], 3, { randomOrder: true })];
  assert.deepStrictEqual(matching({ questions: mixed }, /spread unevenly/), []);
});

test('an option that refers to others by position is found when the options are shuffled', () => {
  const references = [
    'All of the above', 'none of the above', 'Both of the above', 'Answers A and B',
    'option 1 or 3', 'Alle oben genannten', 'keine der obigen', 'Beide vorherigen',
    'Antworten A und C'
  ];
  for (const reference of references) {
    const quiz = { questions: [mc('Which?', ['a', 'b', reference], [2], { randomOrder: true })] };
    const warning = matching(quiz, /refers to other options/);
    assert.strictEqual(warning.length, 1, reference);
    assert.match(warning[0], /^question 1, option 3: refers to other options by where they stand/);
    assert.match(warning[0].replace(/\s+/g, ' '), /Remove "randomOrder": true to keep the order as written/);
  }
  // Kept in order, meaning the same in any order, or an ordinary option: nothing to say.
  for (const extra of [{}, { randomOrder: false }]) {
    assert.deepStrictEqual(matching({ questions: [mc('Which?', ['a', 'All of the above'], [1], extra)] }, /refers to/), []);
  }
  for (const option of ['None of them', 'all of these', 'Keine davon', 'above 100 ms', 'Allele']) {
    const quiz = { questions: [mc('Which?', ['a', option], [0], { randomOrder: true })] };
    assert.deepStrictEqual(matching(quiz, /refers to/), [], option);
  }
});

test('an option that refers to others is found through its markup', () => {
  const marked = [
    '<b>All</b> of the above', 'All of the <em>above</em>', 'Answers <code>A</code> and <code>B</code>',
    'None of the&nbsp;above', '<strong>Keine</strong> der obigen'
  ];
  for (const option of marked) {
    const quiz = { questions: [mc('Which?', ['a', 'b', option], [2], { randomOrder: true })] };
    assert.strictEqual(matching(quiz, /refers to other options/).length, 1, option);
  }
});

test('the warning about an option that refers to others has its line', () => {
  const quiz = { questions: [mc('Which?', ['a', 'None of the above'], [1], { randomOrder: true })] };
  const [warning] = checkAuthoring(quiz, JSON.stringify(quiz, null, 2)).filter((w) => /refers to/.test(w));
  assert.match(warning, /^line \d+/);
});

test('an even spread, and too few questions, raise nothing', () => {
  assert.deepStrictEqual(matching({ questions: singles([1, 0, 2, 2, 1, 0, 1, 2, 0]) }, /spread unevenly/), []);
  assert.deepStrictEqual(matching({ questions: singles([0, 0, 0, 0]) }, /spread unevenly/), []);
  // Mixed option counts: a lone question with many options is pooled, not a pattern.
  const mixed = [...singles([1, 0, 2, 1, 2, 0]), mc('Many?', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], [7])];
  assert.deepStrictEqual(matching({ questions: mixed }, /spread unevenly/), []);
});

test('multiple choice with one correct option throughout is found', () => {
  const warning = matching({ questions: singles([1, 0, 2, 2, 1]) }, /^All \d+ multiple-choice questions have/);
  assert.strictEqual(warning.length, 1);
  assert.match(warning[0], /^All 5 multiple-choice questions/);
  const withMulti = { questions: [...singles([1, 0, 2, 2]), mc('Which?', ['a', 'b', 'c'], [0, 2])] };
  assert.deepStrictEqual(matching(withMulti, /^All \d+ multiple-choice questions have/), []);
});

test('a quiz of one question type only is found', () => {
  const quiz = { questions: [1, 2, 3, 4, 5].map((n) => short(`Term ${n}?`, [`term${n}`])) };
  assert.match(matching(quiz, /questions are/)[0],
    /All 5 questions are short-answer questions\. Quizzy also has\s+multiple-choice, estimation and\s+ordering/);
});

test('whole-quiz advice never claims a line', () => {
  const quiz = { questions: singles([0, 0, 0, 0, 0, 0]) };
  const warnings = checkAuthoring(quiz, JSON.stringify(quiz, null, 2));
  assert.ok(warnings.length >= 3);
  for (const warning of warnings) assert.doesNotMatch(warning, /^line /);
});

/* ---------------------------------------------------- years and hints */

test('an estimation question asking for a year is found', () => {
  const quiz = goodQuiz();
  quiz.questions[5] = estimate('In which year was AES standardised?', 2001);
  assert.match(matching(quiz, /looks like a year/)[0], /question 6: correctAnswer .*±200 years/s);

  quiz.questions[5] = estimate('Wann fiel die Mauer?', 1989);
  assert.strictEqual(matching(quiz, /looks like a year/).length, 1);

  quiz.questions[5] = estimate('How many students attend the lecture?', 1500);
  assert.deepStrictEqual(matching(quiz, /looks like a year/), []);
});

test('a year with bands of the author\'s own is left alone: they say how close is close enough', () => {
  const quiz = goodQuiz();
  quiz.questions[5] = estimate('In which year was AES standardised?', 2001,
    { bands: [{ within: 0.05, points: 100 }, { within: 0.25, points: 50 }] });
  assert.deepStrictEqual(matching(quiz, /looks like a year/), []);
});

test('a hint that contains the answer is found', () => {
  const quiz = goodQuiz();
  quiz.questions[4].hint = 'Think of a replay attack.';
  assert.match(matching(quiz, /hint contains the answer/)[0], /question 5: hint .*"Replay attack"/s);

  quiz.questions[2].options = ['RSA', 'SHA-256', 'Advanced Encryption Standard'];
  quiz.questions[2].hint = 'Revisit the Advanced Encryption Standard.';
  assert.match(matching(quiz, /hint contains the answer/)[0], /question 3: hint/);
});

test('more than three optional spaces in one answer are pointed to ignoreSpacesAround', () => {
  const quiz = goodQuiz();
  quiz.questions[4] = short('Write the sum.', ['a+b', 'a[ ]+[ ]b[ ]*[ ]c-d'], { match: 'exact' });
  assert.deepStrictEqual(validateQuiz(quiz).errors, []);
  const source = JSON.stringify(quiz, null, 2);
  const [warning, ...more] = matching(quiz, /optional spaces/, source);
  assert.deepStrictEqual(more, []);
  assert.match(warning, /^line \d+: question 5, accepted answer 2: "a\[ \]\+.*" has 4 optional spaces "\[ \]", which expand to 16 spellings/);
  assert.match(warning, /"ignoreSpacesAround" \(for example ">="\) does the same without expanding anything/);

  quiz.questions[4] = short('Write the sum.', ['a[ ]+[ ]b[ ]*c-d'], { match: 'exact' });
  assert.deepStrictEqual(matching(quiz, /optional spaces/), [], 'three are fine');
});

test('a hint that names the topic, wrong options included, is fine', () => {
  const quiz = goodQuiz();
  quiz.questions[4].hint = 'Revisit the slides on replayed messages.';
  quiz.questions[3].options = ['MD5 hashing', 'SHA-3 hashing', 'BLAKE2 hashing'];
  quiz.questions[3].hint = 'Compare MD5 hashing and SHA-3 hashing.';
  assert.deepStrictEqual(matching(quiz, /hint contains the answer/), []);
});

/* ----------------------------------------------------------- the output */

test('the advice is wrapped like the rest, and capped', () => {
  const quiz = { questions: singles([0, 0, 0, 0, 0, 0]) };
  for (const warning of checkAuthoring(quiz)) {
    for (const line of warning.split('\n')) assert.ok(line.length <= 76, `too long: ${line}`);
  }

  const many = goodQuiz();
  for (let i = 0; i < 40; i++) many[`unknown${i}`] = i;
  const warnings = checkAuthoring(many);
  assert.strictEqual(warnings.length, 31);
  assert.match(warnings[30], /^… and 10 more warnings like these\.$/);
});

test('the module can be bundled for the browser', () => {
  const source = readFileSync(new URL('../src/quiz-authoring-advice.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'node:|from '(?:fs|path|url|crypto)'/);
});

test('a property given twice is reported once the text is known', () => {
  const text = JSON.stringify(goodQuiz(), null, 2).replace('"questions"', '"title": "Other",\n  "questions"');
  const quiz = JSON.parse(text);
  assert.strictEqual(matching(quiz, /"title" is given again/, text).length, 1);
  assert.deepStrictEqual(matching(quiz, /is given again/), []);
});

/* ---------------------------------------------------------------- exams */

const options = (n) => Array.from({ length: n }, (_, i) => `Option ${i + 1}`);
const exam = (...questions) => ({ title: 'E', mode: 'exam', examMinutes: 30, questions });
const shuffled = (n, correctIndices, extra = {}) => mc('Which?', options(n), correctIndices, { randomOrder: true, ...extra });

test('a well-written exam gets no advice', () => {
  const quiz = exam(
    shuffled(4, [0, 2], { number: 1 }), shuffled(5, [1, 2], { after: 1 }), shuffled(3, [0]),
    short('Name the attack.', ['Replay']), order('Order them.', ['a', 'b', 'c']), shuffled(4, [1])
  );
  assert.deepStrictEqual(validateQuiz(quiz).errors, []);
  assert.deepStrictEqual(advice(quiz), []);
});

test('an exam question whose all-or-nothing points can be disputed is pointed out', () => {
  const found = (n, correct) => matching(exam(shuffled(n, correct)), /question 1: (options has|correctIndices lists)/);
  assert.match(found(6, [0, 1])[0], /options has 6 entries.*at most 5 options in an exam/);
  assert.match(found(4, [0, 1, 2, 3])[0], /lists 4 of 4 options.*1, 2 or 3 of 4 options should be correct/);
  assert.match(found(5, [4])[0], /lists 1 of 5 options.*2 or 3 of 5 options/);
  assert.match(found(5, [0, 1, 2, 3])[0], /lists 4 of 5/);
  for (const [n, correct] of [[4, [0]], [4, [0, 1, 2]], [5, [0, 1]], [5, [0, 1, 4]], [2, [0]], [3, [0, 1, 2]]]) {
    assert.deepStrictEqual(found(n, correct), [], `${correct.length} of ${n}`);
  }
  // Repeated indices count once.
  assert.strictEqual(found(5, [2, 2]).length, 1);
  assert.deepStrictEqual(matching({ questions: [shuffled(6, [0])] }, /in an exam/i), [], 'not in a live quiz');
});

test('an exam with few possible orders is pointed out', () => {
  const four = exam(...[1, 2, 3, 4].map(() => shuffled(4, [0, 1])));
  assert.match(matching(four, /different order/)[0], /its 4 questions in only 24 different orders.*Add questions; five/);
  const row = exam(...[1, 2, 3, 4, 5, 6].map((number) => shuffled(4, [0], { number, ...(number > 1 ? { after: number - 1 } : {}) })));
  assert.match(matching(row, /different order/)[0], /only 1 different order,.*or use "after" less often/);
  assert.match(matching(exam(shuffled(4, [0])), /different order/)[0], /its 1 question in only 1 different order/);
});

test('advice an exam cannot follow is worded for it', () => {
  const above = exam(mc('Which?', ['a', 'b', 'All of the above'], [2], { randomOrder: true }));
  assert.match(matching(above, /refers to other options/)[0], /without letters\. Rephrase the option\.$/);
  const singles = exam(...[1, 2, 3, 4, 5].map(() => shuffled(4, [0])));
  assert.match(matching(singles, /exactly one correct/)[0], /several correct options: then every/);
});

test('number and after belong to exams, and synonyms of the exam settings are recognised', () => {
  const live = { questions: [mc('Which?', ['a', 'b'], [0], { number: 1 }), mc('And?', ['a', 'b'], [0], { after: 1 })] };
  assert.match(matching(live, /question 1: number/)[0], /only orders the questions of an exam/);
  assert.match(matching(live, /question 2: after/)[0], /this quiz ignores it/);
  assert.match(matching({ exam: true, questions: [mc('Which?', ['a', 'b'], [0])] }, /^exam/)[0], /Did you mean mode\?/);
  assert.match(matching({ minutes: 45, questions: [mc('Which?', ['a', 'b'], [0])] }, /^minutes/)[0], /Did you mean examMinutes\?/);
  assert.match(matching(exam(shuffled(4, [0], { dependsOn: 1 })), /dependsOn/)[0], /Did you mean after\?/);
});
