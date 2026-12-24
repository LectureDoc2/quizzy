/**
 * Advice on how a quiz is written: slips its author cannot see, and patterns
 * that let students guess instead of know.
 *
 * Everything reported here is a warning. A quiz with these problems still runs,
 * and sometimes the author means it -- a quiz of single-answer questions only,
 * a property kept for some other tool -- so none of it may ever stop a room.
 * That is also why the server does not run these checks when a quiz is
 * started: the presenter in front of a lecture hall cannot act on "the correct
 * answer is usually option 1". The author, at the desk, can.
 *
 * Like `quiz-secret-advice.js` it has two front ends, the tools on
 * /documentation.html#tools and `packages/cli/src/validate-quiz.js`, and one
 * implementation, so the advice does not depend on which one an author used.
 * Deliberately free of any Node API: esbuild bundles it into the browser page.
 *
 * The checks come from quizzes that were actually written, most of them with
 * an AI:
 *   - a LaTeX command with one backslash, which JSON turns into a control
 *     character (`\frac` becomes a form feed and "rac") and KaTeX then renders
 *     as something else, without any error;
 *   - a misspelt property (`hints`, `correctIndex`), which the validator
 *     ignores like any property it does not know;
 *   - a property given twice, of which JSON keeps only the last;
 *   - the correct answer nearly always on the same position, in questions
 *     whose options keep their order (no `randomOrder: true`);
 *   - an option that refers to the others by position ("all of the above")
 *     in a question whose options each student sees in another order
 *     (`randomOrder: true`);
 *   - multiple choice where every question has exactly one correct option;
 *   - a note "several answers possible" on only some questions, or a question
 *     that asks for "the two", which tell students how many options are
 *     correct;
 *   - one question type only;
 *   - an estimation question asking for a year, which practice mode scores by
 *     relative error -- 10 % of 1989 is two centuries;
 *   - a hint that contains the answer;
 *   - an accepted answer with so many optional spaces, `[ ]`, that its
 *     spellings multiply, where `ignoreSpacesAround` would expand nothing;
 *   - in an exam, a multiple-choice question whose all-or-nothing points can be
 *     disputed, because it has many options or because nearly all or nearly
 *     none of them are correct; and questions that leave few possible orders.
 */
import { expandAcceptedAnswer, matchOf, optionalSpaceCount } from './short-answer.js';
import { repeatedNames } from './json-location.js';
import { listOrders, predecessorsOf } from './question-order.js';
import { locateQuizMessages } from './quiz-validator.js';

/** More than this many warnings bury the first ones; the rest are counted. */
const MAX_WARNINGS = 30;

/** More optional spaces than this in one accepted answer get a warning. */
const MAX_OPTIONAL_SPACES = 3;

/** Fewer questions than this say nothing about a pattern. */
const MIN_QUESTIONS_FOR_PATTERNS = 5;

/* ------------------------------------------------------------- properties */

const QUIZ_PROPERTIES = [
  'title', 'description', 'author', 'secret', 'mode', 'examMinutes',
  'recordResults', 'leaderboard', 'showCorrectAnswers', 'questions',
];
const COMMON_QUESTION_PROPERTIES = ['type', 'text', 'timeLimit', 'hint', 'comment'];
/** They only order the questions of an exam; see question-order.js. */
const EXAM_QUESTION_PROPERTIES = ['number', 'after'];
const TYPE_PROPERTIES = {
  'multiple-choice': ['options', 'correctIndices', 'randomOrder'],
  'short-answer': ['acceptedAnswers', 'match', 'ignoreSpacesAround'],
  estimation: ['correctAnswer', 'bands'],
  ordering: ['options'],
};
const TYPE_OF_PROPERTY = {
  correctIndices: 'multiple-choice',
  acceptedAnswers: 'short-answer',
  match: 'short-answer',
  ignoreSpacesAround: 'short-answer',
  correctAnswer: 'estimation',
  bands: 'estimation',
};

/**
 * Names authors (and AIs) use for a property, with the ones they probably
 * meant, most likely first. The first one that the question's type has wins.
 */
const ALIASES = {
  correct: ['correctIndices', 'correctAnswer', 'acceptedAnswers'],
  correctindex: ['correctIndices'],
  correctindexes: ['correctIndices'],
  correctoption: ['correctIndices'],
  correctoptions: ['correctIndices'],
  correctanswers: ['correctIndices', 'acceptedAnswers', 'correctAnswer'],
  answer: ['correctAnswer', 'acceptedAnswers', 'correctIndices'],
  answers: ['acceptedAnswers', 'options'],
  solution: ['correctAnswer', 'acceptedAnswers', 'correctIndices'],
  choices: ['options'],
  items: ['options'],
  question: ['text'],
  time: ['timeLimit'],
  duration: ['timeLimit'],
  explanation: ['comment'],
  note: ['comment'],
  notes: ['comment'],
  name: ['title'],
  shuffle: ['randomOrder'],
  shuffled: ['randomOrder'],
  shuffleoptions: ['randomOrder'],
  randomize: ['randomOrder'],
  randomise: ['randomOrder'],
  random: ['randomOrder'],
  band: ['bands'],
  tolerance: ['bands'],
  tolerances: ['bands'],
  ranges: ['bands'],
  scoring: ['bands'],
  exam: ['mode'],
  minutes: ['examMinutes'],
  examduration: ['examMinutes'],
  examtime: ['examMinutes'],
  no: ['number'],
  dependson: ['after'],
  follows: ['after'],
};

const normalizeName = (name) => name.toLowerCase().replace(/[-_\s]/g, '');

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

/** The property `name` was probably meant to be, among `candidates`, or null. */
function suggestProperty(name, candidates) {
  const normalized = normalizeName(name);
  const alias = ALIASES[normalized]?.find((candidate) => candidates.includes(candidate));
  if (alias) return alias;

  const tolerance = normalized.length >= 8 ? 2 : normalized.length >= 4 ? 1 : 0;
  let best = null;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(normalized, candidate.toLowerCase());
    if (distance < bestDistance) [best, bestDistance] = [candidate, distance];
  }
  return bestDistance <= tolerance ? best : null;
}

function unknownProperties(quiz) {
  const found = [];
  for (const key of Object.keys(quiz)) {
    if (QUIZ_PROPERTIES.includes(key)) continue;
    const meant = suggestProperty(key, QUIZ_PROPERTIES);
    found.push(`${key} is not a property of a quiz, so Quizzy ignores it.` +
      (meant ? ` Did you mean ${meant}?` : ''));
  }
  return found;
}

/* --------------------------------------------------- control characters */

/** What JSON makes of `\b`, `\f`, `\n`, `\r` and `\t`, and the LaTeX it hides. */
const ESCAPED_LETTER = { '\b': 'b', '\f': 'f', '\n': 'n', '\r': 'r', '\t': 't' };

const MATH_DELIMITERS = [
  ['$$', '$$'],
  ['\\[', '\\]'],
  ['\\(', '\\)'],
  ['$', '$'],
];

/** Code is not math, and a tab or a line break in it is meant. */
const CODE = /```[\s\S]*?(?:```|$)|<(pre|code)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/** The spans of `text` that the math renderer will treat as LaTeX. */
function mathRegions(text) {
  const blanked = text.replace(CODE, (code) => ' '.repeat(code.length));
  const regions = [];
  let i = 0;
  scan: while (i < blanked.length) {
    for (const [left, right] of MATH_DELIMITERS) {
      if (!blanked.startsWith(left, i)) continue;
      const end = blanked.indexOf(right, i + left.length);
      if (end === -1) continue;
      regions.push([i + left.length, end]);
      i = end + right.length;
      continue scan;
    }
    i++;
  }
  return regions;
}

/**
 * Where a LaTeX command lost its backslash to JSON, or -1.
 *
 * A backspace or a form feed has no business in a quiz at all. A tab, a
 * carriage return, or a line break directly followed by a letter only counts
 * inside math, because code and prose may contain them on purpose.
 */
function lostBackslash(text) {
  const anywhere = text.search(/[\b\f]/);
  if (anywhere !== -1) return anywhere;
  for (const [start, end] of mathRegions(text)) {
    const inside = text.slice(start, end).search(/[\t\r]|\n(?=[A-Za-z])/);
    if (inside !== -1) return start + inside;
  }
  return -1;
}

/** Control characters made visible: ␌ for a form feed, ␉ for a tab. */
const showControls = (text) =>
  text.replace(/[\u0000-\u001f]/g, (c) => String.fromCharCode(0x2400 + c.charCodeAt(0)));

function describeLostBackslash(where, text, index) {
  const letters = /^[A-Za-z]*/.exec(text.slice(index + 1))[0];
  const command = `\\${ESCAPED_LETTER[text[index]]}${letters}`;
  const from = Math.max(0, index - 15);
  const to = Math.min(text.length, index + 1 + letters.length + 15);
  const excerpt = (from > 0 ? '…' : '') + showControls(text.slice(from, to)) + (to < text.length ? '…' : '');
  return `${where} contains an invisible character near "${excerpt}": the LaTeX command ` +
    `${command} was written with one backslash, which JSON reads as a control character, ` +
    `so the formula is shown wrongly. Write it with two: \\${command}.`;
}

function lostBackslashes(quiz) {
  const found = [];
  const check = (where, value) => {
    if (typeof value !== 'string') return;
    const index = lostBackslash(value);
    if (index !== -1) found.push(describeLostBackslash(where, value, index));
  };
  check('title', quiz.title);
  quiz.questions.forEach((question, q) => {
    check(`question ${q + 1}: text`, question.text);
    if (question.type === 'multiple-choice' || question.type === 'ordering') {
      question.options.forEach((option, o) => check(`question ${q + 1}, option ${o + 1}: the option`, option));
    }
    check(`question ${q + 1}: hint`, question.hint);
  });
  return found;
}

/* -------------------------------------------------- question properties */

function questionProperties(quiz) {
  const found = [];
  const exam = quiz.mode === 'exam';
  quiz.questions.forEach((question, q) => {
    const own = [
      ...COMMON_QUESTION_PROPERTIES, ...TYPE_PROPERTIES[question.type],
      ...(exam ? EXAM_QUESTION_PROPERTIES : []),
    ];
    for (const key of Object.keys(question)) {
      if (own.includes(key)) continue;
      const at = `question ${q + 1}: ${key}`;
      if (EXAM_QUESTION_PROPERTIES.includes(key)) {
        found.push(`${at} only orders the questions of an exam ("mode": "exam"); this quiz ignores it.`);
        continue;
      }
      if (TYPE_OF_PROPERTY[key]) {
        found.push(`${at} belongs to ${TYPE_OF_PROPERTY[key]} questions; this ${question.type} question ignores it.`);
        continue;
      }
      if (key === 'options') {
        found.push(`${at} belongs to multiple-choice and ordering questions; this ${question.type} question ignores it.`);
        continue;
      }
      const meant = suggestProperty(key, own);
      found.push(`${at} is not a property of a ${question.type} question, so Quizzy ignores it.` +
        (meant ? ` Did you mean ${meant}?` : ' For notes of your own, use comment.'));
    }
  });
  return found;
}

/* --------------------------------------------- how many options are right */

/** "(several answers possible)" and its relatives, in English and German. */
const SEVERAL_CORRECT_NOTE = new RegExp([
  String.raw`\b(?:several|multiple|more than one)\s+correct\s+(?:answers?|options?|choices?)\b`,
  String.raw`\b(?:several|multiple|more than one)\s+(?:answers?|options?|choices?|statements?)\s+(?:may|can|could|might|are|is|possible|allowed|correct)\b`,
  String.raw`\b(?:select|choose|tick|check|mark)\s+(?:all\s+that\s+apply|one\s+or\s+more)\b`,
  String.raw`\bany\s+number\s+of\s+(?:the\s+)?(?:options|answers|choices)\b`,
  String.raw`\bmehrere\s+(?:richtige|korrekte|zutreffende)\s+(?:Antworten|Antwortm(?:ö|oe)glichkeiten|Optionen|Aussagen)`,
  String.raw`\bmehrere\s+(?:Antworten|Antwortm(?:ö|oe)glichkeiten|Optionen|Aussagen|M(?:ö|oe)glichkeiten)\s+(?:(?:sind|können|koennen|kann)\s+)?(?:m(?:ö|oe)glich|richtig|korrekt|zutreffend|zulässig)`,
  String.raw`Mehrfach(?:auswahl|nennung)`,
  String.raw`\beine\s+oder\s+mehrere\b`,
  String.raw`\bbeliebig\s+viele\s+(?:Antworten|Optionen|Aussagen)`,
].join('|'), 'i');

/** "Which two …", "Welche beiden …": the count, given away in the question. */
const COUNT_IN_QUESTION = new RegExp([
  String.raw`\b(?:which|select|choose|name|pick|tick|mark)\s+(?:the\s+)?(two|three|four|five|both)\b(?!-)`,
  String.raw`\b(?:welche|wählen\s+sie|nennen\s+sie|kreuzen\s+sie)\s+(?:die\s+)?(beiden|zwei|drei|vier|fünf)\b(?!-)`,
].join('|'), 'i');

const COUNT_WORDS = { two: 2, both: 2, zwei: 2, beiden: 2, three: 3, drei: 3, four: 4, vier: 4, five: 5, fünf: 5 };

/** 2, 5 and 9 -- or, past `max`, 2, 5, 9, … */
function listNumbers(numbers, max = 8) {
  if (numbers.length > max) return `${numbers.slice(0, max).join(', ')}, …`;
  if (numbers.length === 1) return String(numbers[0]);
  return `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
}

const multipleChoice = (quiz) =>
  quiz.questions
    .map((question, index) => ({ question, number: index + 1 }))
    .filter(({ question }) => question.type === 'multiple-choice');

function countsInQuestions(quiz) {
  const found = [];
  for (const { question, number } of multipleChoice(quiz)) {
    const count = COUNT_IN_QUESTION.exec(question.text);
    if (!count) continue;
    const said = COUNT_WORDS[(count[1] ?? count[2]).toLowerCase()];
    const listed = new Set(question.correctIndices).size;
    found.push(`question ${number}: text tells students how many options are correct ("${count[0]}"), ` +
      'which makes the question easier. Students are not told the number otherwise; ask without it.' +
      (said !== listed ? ` Besides, it says ${said}, but correctIndices lists ${listed}.` : ''));
  }
  return found;
}

function inconsistentNotes(quiz) {
  const choices = multipleChoice(quiz);
  const noted = choices.filter(({ question }) => SEVERAL_CORRECT_NOTE.test(question.text));
  if (noted.length === 0 || noted.length === choices.length) return [];
  const one = noted.length === 1;
  const others = choices.length - noted.length;
  const otherIsOne = others === 1;
  return [
    `Question${one ? '' : 's'} ${listNumbers(noted.map(({ number }) => number))} say${one ? 's' : ''} ` +
    `that several options can be correct, but the other ${others} multiple-choice ` +
    `question${otherIsOne ? '' : 's'} do${otherIsOne ? 'es' : ''} not, so students know that ` +
    `${otherIsOne ? 'it has' : 'those have'} exactly one correct option. Put the same note on every ` +
    'multiple-choice question, or on none and tell students when you start the quiz.',
  ];
}

/* ------------------------------------------------------ hints and years */

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `phrase` occurs in `text` as a whole word, ignoring case. */
const mentions = (text, phrase) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(phrase)}(?![\\p{L}\\p{N}])`, 'iu').test(text);

const plainText = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** Long enough, and wordy enough, that finding it in a hint is no accident. */
const telling = (phrase, minimum) => phrase.length >= minimum && /\p{L}/u.test(phrase);

function hintsThatGiveAway(quiz) {
  const found = [];
  quiz.questions.forEach((question, q) => {
    if (typeof question.hint !== 'string' || question.hint.trim() === '') return;
    const hint = plainText(question.hint);
    let answer = null;

    if (question.type === 'short-answer') {
      for (const accepted of question.acceptedAnswers) {
        const { variants = [] } = expandAcceptedAnswer(accepted, matchOf(question));
        // Longest first: "Replay attack" says more than "Replay".
        answer = [...variants].sort((a, b) => b.length - a.length)
          .find((variant) => telling(variant, 4) && mentions(hint, variant));
        if (answer) break;
      }
    }

    /* Naming a correct option is only a give-away if no wrong one is named
       as well: "compare ECB, CBC and CTR" points to a topic, not an answer. */
    if (question.type === 'multiple-choice') {
      const options = question.options.map(plainText);
      const named = options.map((option) => telling(option, 5) && mentions(hint, option));
      const correct = new Set(question.correctIndices);
      const namesWrong = named.some((yes, index) => yes && !correct.has(index));
      if (!namesWrong) answer = options.find((option, index) => named[index] && correct.has(index)) ?? null;
    }

    if (answer) {
      found.push(`question ${q + 1}: hint contains the answer ("${answer}"). A hint should say what ` +
        'to revisit, not give the answer away.');
    }
  });
  return found;
}

const ASKS_FOR_A_YEAR = /year|jahr|\bwhen\b|\bwann\b/i;

/**
 * A year asked for as an estimate, scored by self-study's default bands: 10 %
 * of a year is two centuries. Bands of the author's own say how close is close
 * enough, so a question with them is left alone.
 */
function yearEstimates(quiz) {
  const found = [];
  quiz.questions.forEach((question, q) => {
    if (question.type !== 'estimation' || Array.isArray(question.bands)) return;
    const answer = question.correctAnswer;
    if (!Number.isInteger(answer) || answer < 1000 || answer > 2100) return;
    if (!ASKS_FOR_A_YEAR.test(plainText(question.text))) return;
    const tenPercent = Math.round(answer / 10);
    found.push(`question ${q + 1}: correctAnswer looks like a year (${answer}). In self-study an ` +
      `estimate scores full points within 10 % of the answer, which here is ±${tenPercent} years, ` +
      'so nearly every guess scores. Ask for a quantity, or put events in order with an ordering question.');
  });
  return found;
}

/**
 * Each optional space doubles an answer's spellings: four make 16, and the
 * limit per question is soon reached. Spaces around symbols are better left to
 * ignoreSpacesAround, which expands nothing.
 */
function manyOptionalSpaces(quiz) {
  const found = [];
  quiz.questions.forEach((question, q) => {
    if (question.type !== 'short-answer') return;
    question.acceptedAnswers.forEach((accepted, a) => {
      const spaces = optionalSpaceCount(accepted);
      if (spaces <= MAX_OPTIONAL_SPACES) return;
      found.push(`question ${q + 1}, accepted answer ${a + 1}: ${JSON.stringify(accepted)} has ${spaces} optional ` +
        `spaces "[ ]", which expand to ${2 ** spaces} spellings, and each further one doubles them. For spaces ` +
        'around symbols, "ignoreSpacesAround" (for example ">=") does the same without expanding anything.');
    });
  });
  return found;
}

/* -------------------------------------------------------- whole-quiz patterns */

/**
 * The 1 % point of the chi-square distribution with `df` degrees of freedom,
 * by the Wilson-Hilferty approximation (within 1 % of the tables for df >= 1).
 */
function chiSquareCritical(df) {
  const z = 2.326; // the standard normal's 99th percentile
  const a = 2 / (9 * df);
  return df * (1 - a + z * Math.sqrt(a)) ** 3;
}

/**
 * Whether the correct options of the single-answer questions sit on some
 * positions far more often than chance would put them there. Only questions
 * that keep their order count: those with `randomOrder: true` are shown to
 * each student in an order of their own, so where the author put the correct
 * option says nothing.
 *
 * A question with n options puts its correct answer on each position with
 * probability 1/n, so the expected count of a position is the sum of 1/n over
 * the questions that have that position. Positions few questions have (a lone
 * question with eight options) are pooled into the last well-filled one, and a
 * chi-square test at 1 % decides. A quiz written at random raises this one
 * time in a hundred; "always option 1" raises it from five questions on.
 */
function positionBias(quiz) {
  const singles = multipleChoice(quiz)
    .map(({ question }) => question)
    .filter((question) => question.randomOrder !== true && new Set(question.correctIndices).size === 1);
  if (singles.length < MIN_QUESTIONS_FOR_PATTERNS) return [];

  const positions = Math.max(...singles.map((question) => question.options.length));
  const observed = new Array(positions).fill(0);
  const expected = new Array(positions).fill(0);
  for (const question of singles) {
    observed[question.correctIndices[0]]++;
    for (let p = 0; p < question.options.length; p++) expected[p] += 1 / question.options.length;
  }

  // `expected` never grows with the position, so the well-filled ones come first.
  const kept = expected.filter((e) => e >= 1).length;
  if (kept < 2) return [];
  const pooled = (values) => [
    ...values.slice(0, kept - 1),
    values.slice(kept - 1).reduce((sum, value) => sum + value, 0),
  ];
  const o = pooled(observed);
  const e = pooled(expected);
  const chiSquare = o.reduce((sum, value, p) => sum + (value - e[p]) ** 2 / e[p], 0);
  if (chiSquare < chiSquareCritical(kept - 1)) return [];

  const spread = observed.map((count, p) => `option ${p + 1}: ${count}×`).join(', ');
  return [
    `In the ${singles.length} multiple-choice questions with one correct option that keep their ` +
    `order, the correct option is spread unevenly (${spread}). Students notice such patterns ` +
    'and guess from them. Reorder the options of some questions, and adjust correctIndices; ' +
    'or add "randomOrder": true to questions whose order does not matter, so that every ' +
    'student sees their options in an order of their own.',
  ];
}

/**
 * Words with which an option points at the other options by where they stand
 * or by their letter, in English and German, the languages quizzes here are
 * written in. "None of them" is not among them: it means the same anywhere.
 */
const REFERS_TO_POSITIONS = new RegExp([
  String.raw`\b(?:all|none|both|neither) of the above\b`,
  String.raw`\b(?:answers?|options?) [A-Z1-9] (?:and|or) [A-Z1-9]\b`,
  String.raw`\b(?:alle|keine|beide)(?: der| die)? (?:oben genannten|obigen|vorherigen|vorigen)\b`,
  String.raw`\b(?:antworten?|optionen?) [A-Z1-9] (?:und|oder) [A-Z1-9]\b`,
].join('|'), 'i');

/** An option as a student reads it: without markup, with &nbsp; as a space. */
const readableText = (html) => plainText(html.replace(/&nbsp;/gi, ' '));

/**
 * An option that points at the others by position or letter, in a question
 * whose options each student sees in an order of their own (`randomOrder:
 * true`): "all of the above" may then stand at the top. Matched against the
 * text without its markup, so that "<b>All</b> of the above" is found too.
 */
function shuffledReferences(quiz) {
  const found = [];
  // An exam accepts no other order, so there the option has to change.
  const remedy = quiz.mode === 'exam'
    ? 'Rephrase the option.'
    : 'Remove "randomOrder": true to keep the order as written, or rephrase the option.';
  for (const { question, number } of multipleChoice(quiz)) {
    if (question.randomOrder !== true) continue;
    const option = question.options.findIndex((text) => REFERS_TO_POSITIONS.test(readableText(text)));
    if (option === -1) continue;
    found.push(`question ${number}, option ${option + 1}: refers to other options by where they ` +
      'stand or by their letter, but with "randomOrder": true every student sees the options in ' +
      `an order of their own, without letters. ${remedy}`);
  }
  return found;
}

function onlySingleAnswers(quiz) {
  const choices = multipleChoice(quiz);
  if (choices.length < MIN_QUESTIONS_FOR_PATTERNS) return [];
  if (!choices.every(({ question }) => new Set(question.correctIndices).size === 1)) return [];
  return [
    `All ${choices.length} multiple-choice questions have exactly one correct option. Students ` +
    'are not told how many options are correct, so give some questions several correct options' +
    `${quiz.mode === 'exam' ? '' : ' (now and then all of them, rarely none)'}: then every option ` +
    'has to be judged on its own.',
  ];
}

/* ------------------------------------------------------------------ exams */

/**
 * How many options of an exam's multiple-choice question may be correct, by
 * the number of its options. A question scores 100 points if exactly the
 * correct options are selected, and 0 otherwise. That is easy to defend as long
 * as there are few options to judge, and some of each kind.
 */
const CORRECT_OPTIONS_IN_EXAM = {
  4: { min: 1, max: 3, words: '1, 2 or 3' },
  5: { min: 2, max: 3, words: '2 or 3' },
};
const MAX_OPTIONS_IN_EXAM = 5;

function disputableGrading(quiz) {
  if (quiz.mode !== 'exam') return [];
  const found = [];
  for (const { question, number } of multipleChoice(quiz)) {
    const count = question.options.length;
    const correct = new Set(question.correctIndices).size;
    if (count > MAX_OPTIONS_IN_EXAM) {
      found.push(`question ${number}: options has ${count} entries. One wrong tick among so many costs ` +
        `all points, so students may dispute the grading. Use at most ${MAX_OPTIONS_IN_EXAM} options in an exam.`);
      continue;
    }
    const range = CORRECT_OPTIONS_IN_EXAM[count];
    if (range && (correct < range.min || correct > range.max)) {
      found.push(`question ${number}: correctIndices lists ${correct} of ${count} options. In an exam, ` +
        `${range.words} of ${count} options should be correct; then it is reasonable that a question ` +
        'scores all points or none.');
    }
  }
  return found;
}

/** Fewer possible orders than this, and neighbours will see the same questions. */
const MIN_ORDERS_IN_EXAM = 120;

function fewOrders(quiz) {
  if (quiz.mode !== 'exam') return [];
  const orders = listOrders(predecessorsOf(quiz.questions), MIN_ORDERS_IN_EXAM - 1);
  if (!orders) return [];
  const constrained = quiz.questions.some((question) => question.after !== undefined);
  return [
    `This exam can put its ${quiz.questions.length} question${quiz.questions.length === 1 ? '' : 's'} in only ` +
    `${orders.length} different order${orders.length === 1 ? '' : 's'}, so several students see the same ` +
    `questions at the same time. Add questions${constrained ? ', or use "after" less often' : ''}; five ` +
    'questions in any order already have 120.',
  ];
}

const QUESTION_TYPES = ['multiple-choice', 'short-answer', 'estimation', 'ordering'];

function singleType(quiz) {
  const types = new Set(quiz.questions.map((question) => question.type));
  if (quiz.questions.length < MIN_QUESTIONS_FOR_PATTERNS || types.size !== 1) return [];
  const [type] = types;
  const others = QUESTION_TYPES.filter((other) => other !== type);
  return [
    `All ${quiz.questions.length} questions are ${type} questions. Quizzy also has ` +
    `${others.slice(0, -1).join(', ')} and ${others.at(-1)} questions; a mix makes a quiz more ` +
    'varied and asks for knowledge in different ways.',
  ];
}

/* ------------------------------------------------------------- formatting */

/** Lines of at most `width` characters, continued with an indent, as the
    other advice is: the tools page keeps line breaks and does not wrap. */
function wrap(text, width = 76) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && (line.length + 1 + word.length) > width) {
      lines.push(line);
      line = `    ${word}`;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  lines.push(line);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ entry */

/** The messages of `check` about parts of the quiz, each with its line if `source` is given. */
function locatedMessages(check, quiz, source) {
  /* A warning about one part names it the way the validator's messages do
     (`question 3: hint ...`), so locateQuizMessages() finds its line. */
  const messages = check(quiz).map((message) => wrap(message));
  return source === undefined ? messages : locateQuizMessages(source, messages);
}

/**
 * What the quiz says without any effect: properties Quizzy does not know, or
 * not for this type of question, and values replaced by a later one of the same
 * name. A part of checkAuthoring(), for callers that take it more seriously.
 *
 * @param {object} quiz A quiz that passed `validateQuiz`.
 * @param {string} [source] The quiz's JSON as written.
 * @returns {string[]}
 */
export function checkIgnored(quiz, source) {
  return [
    ...(source === undefined ? [] : repeatedNames(source)),
    ...locatedMessages(unknownProperties, quiz, source),
    ...locatedMessages(questionProperties, quiz, source),
  ];
}

/**
 * @param {object} quiz A quiz that passed `validateQuiz`.
 * @param {string} [source] The quiz's JSON as written. With it, a warning
 *   about one part of the quiz gets that part's line, as the validator's
 *   messages do; warnings about the quiz as a whole get none.
 * @returns {string[]} the warnings, slips first.
 */
export function checkAuthoring(quiz, source) {
  const about = (check) => locatedMessages(check, quiz, source);
  // A warning about the whole quiz has no line, and must not be given the first one.
  const overall = (check) => check(quiz).map((message) => wrap(message));

  const warnings = [
    ...about(lostBackslashes),
    ...checkIgnored(quiz, source),
    ...about(disputableGrading),
    ...about(countsInQuestions),
    ...overall(inconsistentNotes),
    ...about(shuffledReferences),
    ...overall(positionBias),
    ...overall(onlySingleAnswers),
    ...overall(singleType),
    ...overall(fewOrders),
    ...about(yearEstimates),
    ...about(hintsThatGiveAway),
    ...about(manyOptionalSpaces),
  ];

  if (warnings.length <= MAX_WARNINGS) return warnings;
  return [
    ...warnings.slice(0, MAX_WARNINGS),
    `… and ${warnings.length - MAX_WARNINGS} more warnings like these.`,
  ];
}
