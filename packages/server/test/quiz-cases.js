import { randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';

export const intensive = process.env.QUIZ_INTENSIVE === '1';
export const seed = Number(process.env.FUZZ_SEED ?? (intensive ? randomInt(2 ** 31) : 261218));
export const runs = Number(process.env.FUZZ_RUNS ?? (intensive ? 1000 : 40));
if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed)) {
  throw new Error('Expected integer FUZZ_SEED and positive integer FUZZ_RUNS');
}

export function evidence(name, quiz) {
  const dir = new URL('../test-results/quiz-fuzz/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const base = fileURLToPath(new URL(name, dir));
  writeFileSync(base + '.json', JSON.stringify(quiz, null, 2));
  return base;
}

const dir = new URL('../../../quizzes/demo/', import.meta.url);
const demos = readdirSync(dir).filter(f => f.endsWith('.json')).sort()
  .map(f => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));

export const svg = width => `<svg width="${width}" height="24"><circle cx="12" cy="12" r="10"/></svg>`;
const words = fc.constantFrom('Δ', '🧑🏽‍🚀', 'e\u0301', 'a\u200bb', 'مرحبا', '漢字', 'x'.repeat(96));
const rich = fc.constantFrom('<strong>bold</strong>', '$x^2$', svg(80), 'A &amp; B');
const fragments = fc.array(fc.oneof(words, rich, fc.string({ maxLength: 20 }),
  fc.constantFrom('<em>open', '$x^{', '<svg>', '\n```js\nlet a =', '\n```\n$PATH\n```\n')),
  { maxLength: 5 }).map(parts => parts.join(' '));
const text = fc.oneof(fragments, words, rich, fc.constantFrom('\n```\n$PATH\n```\n', '', 'a'.repeat(20000)));
const option = fc.oneof(fragments, words, fc.constant('o'.repeat(4998)));
const options = maxLength => fc.array(option, { minLength: 2, maxLength })
  .map(values => values.map((value, i) => i + value));

const question = fc.oneof(
  fc.record({ type: fc.constant('multiple-choice'), text, options: options(26), correctIndices: fc.constant([1]) }),
  fc.record({ type: fc.constant('ordering'), text, options: options(10) }),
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
      case 1: q.text = 'x'.repeat(20001); break;
      case 2: quiz.questions = null; break;
      case 3: quiz.questions[0] = null; break;
      case 4: q.type = 'unknown'; break;
      case 5: Object.assign(q, { type: 'multiple-choice', options: ['A', 'B'], correctIndices: [2] });
    }
    return quiz;
  });

// Keep every question type in every browser run, even with one sample.
const choice = demos.flatMap(quiz => quiz.questions).find(q =>
  q.type === 'multiple-choice' && !/[<$]/.test(q.text + q.options.join('')));
export const phoneQuiz = fc.tuple(words, rich, words, fc.integer({ min: 1, max: 99 }))
  .map(([word, markup, answer, number]) => ({
    title: 'Quiz variations', secret: 'quiz-fuzz-test',
    questions: [
      { type: 'multiple-choice', text: 'Pick ' + markup, options: [word, 'Other'], correctIndices: [0] },
      { type: 'ordering', text: 'Order ' + word, options: ['A ' + markup, 'B ' + answer] },
      { type: 'short-answer', text: 'Type ' + answer, acceptedAnswers: [answer] },
      { type: 'estimation', text: 'Estimate $x$\n\n```\n$PATH\n```', correctAnswer: number },
      { ...choice, text: choice.text + ' ' + markup }
    ]
  }));
