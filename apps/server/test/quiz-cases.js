/**
 * Quizzes for quiz-fuzz.test.js, made up by fast-check, and the quizzes the
 * browser version plays on phones.
 */
import { readFileSync, readdirSync } from 'node:fs';
import * as fc from 'fast-check';
import { QUIZ_LIMITS } from '@quizzy/core/quiz-validator.js';

const dir = new URL('../../web/demo-quizzes/', import.meta.url);
const demos = readdirSync(dir).filter(f => f.endsWith('.json')).sort()
  .map(f => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));

export const svg = width => `<svg width="${width}" height="24"><circle cx="12" cy="12" r="10"/></svg>`;

/** Text that is hard to lay out or to measure, and the kinds of markup a quiz may hold. */
export const WORDS = ['Δ', '🧑🏽‍🚀', 'é', 'a​b', 'مرحبا', '漢字', 'x'.repeat(96)];
export const MARKUP = ['<strong>bold</strong>', '$x^2$', '$\\frac{a}{b}$', svg(80), 'A &amp; B'];

const words = fc.constantFrom(...WORDS);
const rich = fc.constantFrom(...MARKUP);
const fragments = fc.array(fc.oneof(words, rich, fc.string({ maxLength: 20 }),
  fc.constantFrom('<em>open', '$x^{', '<svg>', '\n```js\nlet a =', '\n```\n$PATH\n```\n')),
  { maxLength: 5 }).map(parts => parts.join(' '));
const text = fc.oneof(fragments, words, rich,
  fc.constantFrom('\n```\n$PATH\n```\n', '', 'a'.repeat(QUIZ_LIMITS.maxTextLength)));
// Room for the index that options() puts in front: at most two digits.
const option = fc.oneof(fragments, words, fc.constant('o'.repeat(QUIZ_LIMITS.maxOptionLength - 2)));
const options = maxLength => fc.array(option, { minLength: 2, maxLength })
  .map(values => values.map((value, i) => i + value));

const question = fc.oneof(
  fc.record({ type: fc.constant('multiple-choice'), text, options: options(QUIZ_LIMITS.maxOptions), correctIndices: fc.constant([1]) }),
  fc.record({ type: fc.constant('ordering'), text, options: options(QUIZ_LIMITS.maxOrderingItems) }),
  fc.record({ type: fc.constant('short-answer'), text, acceptedAnswers: fc.tuple(words) }),
  fc.record({ type: fc.constant('estimation'), text, correctAnswer: fc.oneof(fc.integer(), fc.constantFrom(0, Number.MAX_VALUE)) })
);
export const generated = fc.record({ title: words, questions: fc.array(question, { minLength: 1, maxLength: 4 }) });

// Copy before editing. fast-check can reuse the same value during shrinking.
export const mutated = fc.tuple(fc.constantFrom(...demos), fc.nat(), fragments, words)
  .map(([source, n, suffix, prefix]) => {
    const quiz = structuredClone(source);
    const q = quiz.questions[n % quiz.questions.length];
    q.text += ' ' + suffix;
    if (q.options) q.options[0] = prefix + q.options[0];
    return quiz;
  });

export const invalid = fc.tuple(fc.oneof(generated, mutated), fc.integer({ min: 0, max: 5 }))
  .map(([source, change]) => {
    const quiz = structuredClone(source);
    const q = quiz.questions[0];
    switch (change) {
      case 0: delete q.text; break;
      case 1: q.text = 'x'.repeat(QUIZ_LIMITS.maxTextLength + 1); break;
      case 2: quiz.questions = null; break;
      case 3: quiz.questions[0] = null; break;
      case 4: q.type = 'unknown'; break;
      case 5: Object.assign(q, { type: 'multiple-choice', options: ['A', 'B'], correctIndices: [2] });
    }
    return quiz;
  });

// Shaped like a quiz, with any JSON in any property, so that the checks behind
// the first one are reached too.
const anything = fc.jsonValue({ maxDepth: 2 });
const loose = fc.record({
  type: fc.oneof(fc.constantFrom('multiple-choice', 'ordering', 'short-answer', 'estimation'), anything),
  text: fc.oneof(text, anything),
  options: fc.oneof(fc.array(option, { maxLength: 4 }), anything),
  correctIndices: anything, acceptedAnswers: anything, correctAnswer: anything, bands: anything
}, { requiredKeys: [] });
export const unknown = fc.oneof(
  fc.record({ title: fc.oneof(words, anything), questions: fc.oneof(fc.array(loose, { maxLength: 3 }), anything) },
    { requiredKeys: [] }),
  fc.jsonValue()
);

// Every word and every kind of markup, in every question type, in one run.
const choice = demos.flatMap(quiz => quiz.questions).find(q =>
  q.type === 'multiple-choice' && !/[<$]/.test(q.text + q.options.join('')));
export const phoneQuiz = {
  title: 'Quiz variations', secret: 'quiz-fuzz-test',
  questions: [
    { type: 'multiple-choice', text: 'Pick ' + MARKUP.join(' '), options: [...WORDS, ...MARKUP], correctIndices: [0] },
    { type: 'ordering', text: 'Order ' + WORDS.join(' '), options: MARKUP.map((markup, i) => `${i + 1} ${markup}`) },
    { type: 'short-answer', text: 'Type ' + WORDS.join(' or '), acceptedAnswers: WORDS },
    { type: 'estimation', text: 'Estimate $x$\n\n```\n$PATH\n```', correctAnswer: 42 },
    { ...choice, text: choice.text + ' ' + MARKUP.join(' ') }
  ]
};

// Keep browser samples short enough to play on every phone. The Node
// generators above also exercise the full field lengths and malformed markup.
const line = fc.array(fc.oneof(words, rich), { minLength: 1, maxLength: 4 })
  .map(parts => parts.join(' '));
export const generatedPhoneQuiz = fc.tuple(line, line, line, line, words, fc.integer({ min: 1, max: 999 }))
  .map(([prompt, first, second, third, answer, number]) => ({
    title: 'Generated quiz', secret: 'quiz-fuzz-test',
    questions: [
      { type: 'multiple-choice', text: prompt, options: ['A ' + first, 'B ' + second], correctIndices: [0] },
      { type: 'ordering', text: first, options: ['1 ' + second, '2 ' + third, '3 ' + prompt] },
      { type: 'short-answer', text: second, acceptedAnswers: [answer] },
      { type: 'estimation', text: third, correctAnswer: number }
    ]
  }));
