/**
 * Structural validation of a quiz, before it is allowed to create a room.
 *
 * The sanitizer next door answers a different question: it scrubs *markup* the
 * lecturer wrote, on the assumption that the lecturer is trusted and merely
 * fallible. This module answers "is this thing shaped like a quiz at all", and
 * it exists because the answer used to be discovered much later and much worse.
 *
 * A quiz reaches the server as arbitrary JSON. Scoring, the results view and the
 * auto-end timer all assume a particular shape -- `correctIndices` is an array,
 * `options` is an array of strings, `timeLimit` is a number. When that
 * assumption failed it failed inside a `setTimeout`, outside every `try`, which
 * in Node means the process exits: one lecturer's malformed JSON took down every
 * other lecture running on the same host.
 *
 * So the shape is checked once, here, at the only door a quiz can come through,
 * and a quiz that does not pass never becomes a room. The caller reports the
 * problems to the presenter, who is the one person able to fix them.
 *
 * Every limit below is also a denial-of-service bound. They are deliberately far
 * above anything a real lecture needs -- the point is to make the memory a
 * single `create_room` can pin down finite, not to be opinionated about teaching.
 */

import { SHORT_ANSWER_LIMITS, MATCH_MODES, expandAcceptedAnswer, ignoreSpacesAroundError, matchOf } from './short-answer.js';
import { ORDERING_LIMITS } from './ordering.js';
import { locateJsonPath } from './json-location.js';
import { findCycle, MAX_QUESTION_NUMBER, numbersIn, predecessorsOf } from './question-order.js';

/** Bounds. Generous for a lecture, finite for an attacker. */
const LIMITS = {
  maxQuestions: 200,
  maxOptions: 26, // one per letter, which is already absurd on a projector
  maxTitleLength: 500,
  maxTextLength: 20000,
  maxOptionLength: 5000,
  maxTimeLimitSeconds: 3600,
  ...SHORT_ANSWER_LIMITS,
  ...ORDERING_LIMITS,
};

const QUESTION_TYPES = new Set(['multiple-choice', 'estimation', 'short-answer', 'ordering']);

/**
 * The bands of an estimation question: how far off an estimate may be, as a
 * percentage of the correct answer, for how many points. See
 * Room.estimationBandsFor().
 *
 * `within` has at most three decimals, so 0.001 % is the narrowest band: the
 * join page shows a percentage with up to three decimals, and must show the one
 * the estimate is scored by. That is also far wider than the rounding error of
 * the scoring's floating-point arithmetic.
 */
const BAND_LIMITS = { maxBands: 5, minWithin: 0.001, maxWithin: 1000, withinDecimals: 3 };

/** Whether `value` is written with at most `decimals` decimals. */
const hasAtMostDecimals = (value, decimals) => {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale === value;
};

/** What a graded quiz's author is shown to write. */
const BANDS_EXAMPLE = '"bands": [{"within": 5, "points": 100}, {"within": 10, "points": 50}, {"within": 20, "points": 25}]';

/**
 * What a quiz records about its participants for the lecturer's export; the
 * first is the default. See Room.recordMode().
 *
 *   "none"   nothing that names anybody
 *   "named"  name and final score of the participants who agree to it
 *   "all"    name and every answer of every participant, for grading
 */
const RECORD_MODES = ['none', 'named', 'all'];

/**
 * What a participant is told about how everybody stands; the first is the
 * default. See Room.leaderboardMode().
 *
 *   "complete"   the leaderboard, with everybody's name and score
 *   "rank-only"  their own score and place, and how many take part
 *   "none"       their own score
 */
const LEADERBOARD_MODES = ['complete', 'rank-only', 'none'];

/**
 * How a quiz runs; the first is the default.
 *
 *   "live"   the lecturer moves everybody from question to question
 *   "exam"   a student-driven exam: every student works through the questions
 *            alone, in an order of their own, within one time limit
 */
const QUIZ_MODES = ['live', 'exam'];

/** How long an exam may take, before the lecturer extends it. */
const EXAM_MINUTES = { min: 1, max: 480 };

/**
 * The options of a quiz as a whole. Listed so that a key which differs from
 * one of them only in case can be refused: the validator ignores properties it
 * does not know, and a `leaderBoard: "none"` that is silently ignored shows a
 * graded quiz's results to the whole room.
 */
const QUIZ_OPTIONS = ['mode', 'examMinutes', 'recordResults', 'leaderboard', 'showCorrectAnswers'];

const oneOf = (values) => values.map((value) => `"${value}"`).join(', ');

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * @param {unknown} quiz
 * @returns {{valid: boolean, errors: string[], warnings: string[]}} `errors`
 *   is empty iff valid. `warnings` are about a quiz that can be played as it
 *   is, but probably not as its author means it. None are raised here at
 *   present -- the authoring advice (quiz-authoring-advice.js) is where such
 *   checks live -- but every caller passes them on, so the field stays.
 */
export function validateQuiz(quiz) {
  return { ...checkQuiz(quiz), warnings: [] };
}

/**
 * The bands of an estimation question, if it has any; see BAND_LIMITS.
 * A band is `{ within, points }`: an estimate at most `within` percent off the
 * correct answer scores `points`, and the first band it fits in counts. So
 * `within` rises from band to band, and `points` never do. The first band gives
 * 100 points, as a right answer to any other question does: everything that
 * counts "correct" answers or adds up the most a quiz can score relies on it.
 */
function checkBands(question, at, fail) {
  const { bands } = question;
  if (!Array.isArray(bands) || bands.length === 0 || bands.length > BAND_LIMITS.maxBands) {
    fail(`${at}: bands must be a list of 1 to ${BAND_LIMITS.maxBands} bands, such as ${BANDS_EXAMPLE}.`);
    return;
  }
  /* A percentage of zero is no percentage: only an exact answer could score,
     whatever the bands say. Better rephrased, e.g. as an offset. */
  if (question.correctAnswer === 0) {
    fail(`${at}: bands need a correctAnswer other than 0, since they are a percentage of it.`);
  }
  bands.forEach((band, index) => {
    const where = `${at}, band ${index + 1}`;
    if (!isPlainObject(band)) {
      fail(`${where}: must be an object such as {"within": 10, "points": 100}.`);
      return;
    }
    const { within, points } = band;
    // Compared with the band before only where that one's value is sound;
    // otherwise its own message says what is wrong.
    const before = index > 0 && isPlainObject(bands[index - 1]) ? bands[index - 1] : {};
    if (typeof within !== 'number' || !Number.isFinite(within) ||
        within < BAND_LIMITS.minWithin || within > BAND_LIMITS.maxWithin ||
        !hasAtMostDecimals(within, BAND_LIMITS.withinDecimals)) {
      fail(`${where}: within must be a percentage from ${BAND_LIMITS.minWithin} to ${BAND_LIMITS.maxWithin}, ` +
        `with at most ${BAND_LIMITS.withinDecimals} decimals.`);
    } else if (typeof before.within === 'number' && within <= before.within) {
      fail(`${where}: within must be larger than in band ${index}.`);
    }
    if (!Number.isInteger(points) || points < 0 || points > 100) {
      fail(`${where}: points must be a whole number from 0 to 100.`);
    } else if (index === 0 && points !== 100) {
      fail(`${where}: points must be 100, so that the closest estimates get full points, ` +
        'as a right answer to any other question does.');
    } else if (Number.isInteger(before.points) && points > before.points) {
      fail(`${where}: points must not be more than in band ${index}.`);
    }
  });
}

/**
 * What an exam demands of the quiz as a whole. Strict where a setting would
 * otherwise be ignored: an author who writes "leaderboard": "complete" expects
 * one, and an exam that silently shows none is not what they checked.
 */
function checkExamSettings(quiz, fail) {
  const { examMinutes } = quiz;
  if (!Number.isInteger(examMinutes) || examMinutes < EXAM_MINUTES.min || examMinutes > EXAM_MINUTES.max) {
    fail(`examMinutes must be a whole number from ${EXAM_MINUTES.min} to ${EXAM_MINUTES.max}: ` +
      'the time every student has for the whole exam, such as "examMinutes": 45.');
  }
  if (RECORD_MODES.includes(quiz.recordResults) && quiz.recordResults !== 'all') {
    fail('recordResults must be "all" in an exam, or left out: an exam records every answer.');
  }
  if (LEADERBOARD_MODES.includes(quiz.leaderboard) && quiz.leaderboard !== 'none') {
    fail('leaderboard must be "none" in an exam, or left out: students see their own score only.');
  }
}

/** What an exam demands of one question, whatever its type. */
function checkExamQuestion(question, at, fail) {
  if (question.timeLimit > 0) {
    fail(`${at}: timeLimit does not apply in an exam: "examMinutes" limits the exam as a whole. Leave it out.`);
  }
  if (question.type !== 'multiple-choice') return;
  if (question.randomOrder !== true) {
    fail(`${at}: randomOrder must be true on a multiple-choice question in an exam, so that every ` +
      'student sees its options in an order of their own. First rephrase any option that refers to ' +
      'the others by position, such as "all of the above".');
  }
  if (Array.isArray(question.correctIndices) && question.correctIndices.length === 0) {
    fail(`${at}: correctIndices is empty; in an exam at least one option must be correct.`);
  }
}

/**
 * `number` and `after`: which questions of an exam come after which others; see
 * question-order.js.
 */
function checkQuestionOrder(questions, fail) {
  const isNumber = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_QUESTION_NUMBER;
  const holder = new Map(); // number -> 1-based position of the question that has it
  let sound = true;
  const refuse = (message) => {
    sound = false;
    fail(message);
  };

  questions.forEach((question, index) => {
    if (!isPlainObject(question) || question.number === undefined) return;
    const at = `question ${index + 1}`;
    if (!isNumber(question.number)) {
      refuse(`${at}: number must be a whole number from 1 to ${MAX_QUESTION_NUMBER}.`);
    } else if (holder.has(question.number)) {
      refuse(`${at}: number ${question.number} is already the number of question ${holder.get(question.number)}.`);
    } else {
      holder.set(question.number, index + 1);
    }
  });

  questions.forEach((question, index) => {
    if (!isPlainObject(question) || question.after === undefined) return;
    const at = `question ${index + 1}`;
    const numbers = numbersIn(question.after);
    if (numbers.length === 0 || !numbers.every(isNumber)) {
      refuse(`${at}: after must be the number of another question, or a list of such numbers.`);
      return;
    }
    const missing = numbers.find((number) => !holder.has(number));
    if (missing !== undefined) {
      refuse(`${at}: after names ${missing}, but no question has "number": ${missing}.`);
    }
  });

  // Anything wrong above would make the message about a circle misleading.
  const cycle = sound ? findCycle(predecessorsOf(questions.map((q) => (isPlainObject(q) ? q : {})))) : null;
  if (cycle) {
    const names = [...cycle, cycle[0]].map((index) => `question ${index + 1}`);
    fail(`question ${cycle[0] + 1}: after leads back to the question itself (${names.join(' after ')}), ` +
      'so there is no order in which the questions could be asked.');
  }
}

function checkQuiz(quiz) {
  const errors = [];

  /* Report several problems at once. A lecturer fixing a quiz five minutes
     before a lecture should not have to rediscover the next error by trying
     again, so validation continues after the first failure wherever it can
     still make sense of the structure. */
  const fail = (message) => {
    if (errors.length < 20) errors.push(message);
  };

  if (!isPlainObject(quiz)) {
    return { valid: false, errors: ['The quiz must be a JSON object.'] };
  }

  if (quiz.title !== undefined) {
    if (typeof quiz.title !== 'string') {
      fail('title must be a string.');
    } else if (quiz.title.length > LIMITS.maxTitleLength) {
      fail(`title is longer than ${LIMITS.maxTitleLength} characters.`);
    }
  }

  /* Strict, like every setting below: with "Exam" or "test" ignored, an exam
     would run as a live quiz and show its answers after every question. */
  if (quiz.mode !== undefined && !QUIZ_MODES.includes(quiz.mode)) {
    fail(`mode must be one of ${oneOf(QUIZ_MODES)}.`);
  }
  const exam = quiz.mode === 'exam';
  if (exam) {
    checkExamSettings(quiz, fail);
  } else if (quiz.examMinutes !== undefined) {
    fail('examMinutes only applies to an exam; add "mode": "exam", or leave it out.');
  }

  /* What the lecturer's export may say about a participant. Strictly one of
     the strings: anything else must not switch on -- or, in a graded quiz,
     silently leave off -- something that collects personal data. */
  if (quiz.recordNamedResults !== undefined) {
    /* Ignored, the old key would quietly stop recording anything. */
    fail('recordNamedResults was replaced by recordResults: write "recordResults": "named" for "recordNamedResults": true, and leave it out for "recordNamedResults": false.');
  }
  if (quiz.recordResults !== undefined && !RECORD_MODES.includes(quiz.recordResults)) {
    fail(`recordResults must be one of ${oneOf(RECORD_MODES)}.`);
  }
  if (quiz.leaderboard !== undefined && !LEADERBOARD_MODES.includes(quiz.leaderboard)) {
    fail(`leaderboard must be one of ${oneOf(LEADERBOARD_MODES)}.`);
  }
  if (quiz.showCorrectAnswers !== undefined && typeof quiz.showCorrectAnswers !== 'boolean') {
    fail('showCorrectAnswers must be true or false.');
  }
  for (const key of Object.keys(quiz)) {
    const option = QUIZ_OPTIONS.find((name) => name !== key && name.toLowerCase() === key.toLowerCase());
    if (option) fail(`${key} is not an option of a quiz; write it as ${option}.`);
  }

  if (!Array.isArray(quiz.questions)) {
    return { valid: false, errors: [...errors, 'questions must be an array.'] };
  }
  if (quiz.questions.length === 0) {
    fail('questions is empty; a quiz needs at least one question.');
  }
  if (quiz.questions.length > LIMITS.maxQuestions) {
    return {
      valid: false,
      errors: [...errors, `questions has ${quiz.questions.length} entries, more than the limit of ${LIMITS.maxQuestions}.`],
    };
  }

  quiz.questions.forEach((question, index) => {
    const at = `question ${index + 1}`;

    if (!isPlainObject(question)) {
      fail(`${at}: must be a JSON object.`);
      return;
    }

    if (!QUESTION_TYPES.has(question.type)) {
      fail(`${at}: type must be one of ${[...QUESTION_TYPES].join(', ')} (got ${JSON.stringify(question.type)}).`);
      return; // the remaining checks are type-specific
    }

    if (typeof question.text !== 'string') {
      fail(`${at}: text must be a string.`);
    } else if (question.text.length > LIMITS.maxTextLength) {
      fail(`${at}: text is longer than ${LIMITS.maxTextLength} characters.`);
    }

    /* A missing time limit means "the presenter ends it", which is a normal way
       to run a question -- only a present-but-nonsensical value is an error. */
    if (question.timeLimit !== undefined && question.timeLimit !== null) {
      const limit = question.timeLimit;
      if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) {
        fail(`${at}: timeLimit must be a non-negative number of seconds.`);
      } else if (limit > LIMITS.maxTimeLimitSeconds) {
        fail(`${at}: timeLimit of ${limit}s exceeds the maximum of ${LIMITS.maxTimeLimitSeconds}s.`);
      }
    }

    if (exam) checkExamQuestion(question, at, fail);

    if (question.options !== undefined && question.type !== 'multiple-choice' && question.type !== 'ordering') {
      fail(`${at}: options only apply to multiple-choice and ordering questions.`);
    }

    if (question.type === 'multiple-choice') {
      if (!Array.isArray(question.options)) {
        fail(`${at}: options must be an array.`);
        return;
      }
      if (question.options.length < 2) {
        fail(`${at}: needs at least two options.`);
      }
      if (question.options.length > LIMITS.maxOptions) {
        fail(`${at}: has ${question.options.length} options, more than the limit of ${LIMITS.maxOptions}.`);
        return;
      }
      question.options.forEach((option, optionIndex) => {
        if (typeof option !== 'string') {
          fail(`${at}, option ${optionIndex + 1}: must be a string.`);
        } else if (option.length > LIMITS.maxOptionLength) {
          fail(`${at}, option ${optionIndex + 1}: is longer than ${LIMITS.maxOptionLength} characters.`);
        }
      });

      /* This is the field whose absence used to kill the process. */
      if (!Array.isArray(question.correctIndices)) {
        fail(`${at}: correctIndices must be an array of option indices.`);
        return;
      }
      for (const correctIndex of question.correctIndices) {
        if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= question.options.length) {
          fail(`${at}: correctIndices contains ${JSON.stringify(correctIndex)}, which is not an index of its options.`);
          break;
        }
      }
    }

    if (question.type === 'estimation') {
      if (typeof question.correctAnswer !== 'number' || !Number.isFinite(question.correctAnswer)) {
        fail(`${at}: correctAnswer must be a finite number.`);
      }
      if (question.bands !== undefined) {
        checkBands(question, at, fail);
      } else if (exam || quiz.recordResults === 'all') {
        /* Ranked, an estimate's points depend on everybody else's: not
           something to record a grade by. */
        fail(`${at}: an estimation question in ${exam ? 'an exam' : 'a quiz that records all answers ("recordResults": "all")'} ` +
          'needs bands, so that its points depend on this answer alone and not on the other ' +
          `participants'. For example: ${BANDS_EXAMPLE}.`);
      }
    } else if (question.bands !== undefined) {
      fail(`${at}: bands only apply to estimation questions.`);
    }

    if (question.type === 'ordering') {
      /* Copied from a multiple-choice question, correctIndices would be
         ignored -- and the author would believe it says which order is right. */
      if (question.correctIndices !== undefined) {
        fail(`${at}: correctIndices does not apply to ordering questions; list the options in the correct order instead.`);
      }
      if (!Array.isArray(question.options)) {
        fail(`${at}: options must be an array, listing the items in the correct order.`);
        return;
      }
      if (question.options.length < LIMITS.minOrderingItems) {
        fail(`${at}: needs at least ${LIMITS.minOrderingItems} options to order.`);
      }
      if (question.options.length > LIMITS.maxOrderingItems) {
        fail(`${at}: has ${question.options.length} options, more than the limit of ${LIMITS.maxOrderingItems} for an ordering question.`);
        return;
      }
      /* Two identical items look the same on the participant's screen, so
         there is no telling which of them goes first -- yet scoring would. */
      const seen = new Map();
      question.options.forEach((option, optionIndex) => {
        if (typeof option !== 'string') {
          fail(`${at}, option ${optionIndex + 1}: must be a string.`);
        } else if (option.length > LIMITS.maxOptionLength) {
          fail(`${at}, option ${optionIndex + 1}: is longer than ${LIMITS.maxOptionLength} characters.`);
        } else {
          const key = option.trim();
          if (seen.has(key)) {
            fail(`${at}, option ${optionIndex + 1}: is the same as option ${seen.get(key) + 1}; the items of an ordering question must differ.`);
          } else {
            seen.set(key, optionIndex);
          }
        }
      });
    }

    /* The validator ignores properties it does not know, so a `fuzzy` left over
       from before `match` would quietly turn into fuzzy matching. */
    if (question.fuzzy !== undefined) {
      fail(`${at}: fuzzy was replaced by match: write "match": "strict" for "fuzzy": false, and leave it out for "fuzzy": true.`);
    }
    if (question.match !== undefined && question.type !== 'short-answer') {
      fail(`${at}: match only applies to short-answer questions.`);
    }
    if (question.ignoreSpacesAround !== undefined && question.type !== 'short-answer') {
      fail(`${at}: ignoreSpacesAround only applies to short-answer questions.`);
    }
    /* With true, each participant sees a multiple-choice question's options in
       an order of their own; without it, in the order as written. Strictly a
       boolean: a "true" string would quietly keep the order the author meant to
       give up. The
       items of an ordering question are always shuffled -- unshuffled, they
       would show the answer. */
    if (question.randomOrder !== undefined) {
      if (question.type === 'ordering') {
        fail(`${at}: randomOrder does not apply to ordering questions; their items are always shuffled.`);
      } else if (question.type !== 'multiple-choice') {
        fail(`${at}: randomOrder only applies to multiple-choice questions.`);
      } else if (typeof question.randomOrder !== 'boolean' && !exam) { // an exam has said so above
        fail(`${at}: randomOrder must be true or false.`);
      }
    }

    if (question.type === 'short-answer') {
      if (question.match !== undefined && !MATCH_MODES.includes(question.match)) {
        fail(`${at}: match must be one of ${MATCH_MODES.map((m) => `"${m}"`).join(', ')}.`);
      }
      if (question.ignoreSpacesAround !== undefined) {
        const error = ignoreSpacesAroundError(question.ignoreSpacesAround);
        if (error) fail(`${at}: ignoreSpacesAround ${error}`);
      }
      const match = matchOf(question);

      const accepted = question.acceptedAnswers;
      if (!Array.isArray(accepted)) {
        fail(`${at}: acceptedAnswers must be an array of strings.`);
        return;
      }
      if (accepted.length === 0) {
        fail(`${at}: acceptedAnswers is empty; at least one answer must be accepted.`);
      }
      if (accepted.length > LIMITS.maxAcceptedAnswers) {
        fail(`${at}: has ${accepted.length} accepted answers, more than the limit of ${LIMITS.maxAcceptedAnswers}.`);
        return;
      }

      let variants = 0;
      accepted.forEach((answer, answerIndex) => {
        const where = `${at}, accepted answer ${answerIndex + 1}`;
        if (typeof answer !== 'string') {
          fail(`${where}: must be a string.`);
          return;
        }
        if (answer.length > LIMITS.maxAcceptedAnswerLength) {
          fail(`${where}: is longer than ${LIMITS.maxAcceptedAnswerLength} characters.`);
          return;
        }
        const expanded = expandAcceptedAnswer(answer, match);
        if (expanded.error) {
          fail(`${where} ${JSON.stringify(answer)} ${expanded.error}`);
          return;
        }
        variants += expanded.variants.length;
      });
      if (variants > LIMITS.maxAnswerVariants) {
        fail(`${at}: the optional parts of acceptedAnswers expand to ${variants} spellings, more than the limit of ${LIMITS.maxAnswerVariants}.`);
      }
    }
  });

  if (exam) checkQuestionOrder(quiz.questions, fail);

  return { valid: errors.length === 0, errors };
}

/**
 * The part of the quiz a message is about, as a JSON path: `question 21:
 * acceptedAnswers must be ...` is `['questions', 20, 'acceptedAnswers']`.
 *
 * It reads the prefixes the messages in this file start with (and that the
 * code renderer and the sanitizer use for their warnings): `question N`,
 * optionally `, option M` or `, accepted answer M`, then `: <property> ...`;
 * or a top-level property, as in `title must be a string.`. A word that is not
 * a property costs nothing: locateJsonPath stops at the deepest part it finds.
 *
 * @param {string} message
 * @returns {Array<string|number>}
 */
export function quizMessagePath(message) {
  const question = /^question (\d+)(?:, (option|accepted answer) (\d+))?(?:: (\w+))?/.exec(message);
  if (question) {
    const [, number, list, item, property] = question;
    const path = ['questions', Number(number) - 1];
    if (list) path.push(list === 'option' ? 'options' : 'acceptedAnswers', Number(item) - 1);
    else if (property) path.push(property);
    return path;
  }
  const property = /^(\w+) /.exec(message);
  return property ? [property[1]] : [];
}

/**
 * The messages about a quiz, each prefixed with the line in `text` -- the
 * quiz's source -- that it is about, and followed by that line with a caret:
 *
 *   line 140: question 21: acceptedAnswers must be an array of strings.
 *     140 |       "acceptedAnswers": "Ausdrücke",
 *         |       ^
 *
 * "question 21" alone leaves the author counting objects in a long file. A
 * message whose place cannot be found is returned as it is.
 *
 * @param {string} text
 * @param {string[]} messages
 * @returns {string[]}
 */
export function locateQuizMessages(text, messages) {
  return messages.map((message) => {
    const path = quizMessagePath(message);
    const place = path.length > 0 ? locateJsonPath(text, path) : null;
    if (!place) return message;
    return `line ${place.line}: ${message}\n${place.excerpt.replace(/^/gm, '  ')}`;
  });
}

export { LIMITS as QUIZ_LIMITS, RECORD_MODES, LEADERBOARD_MODES, QUIZ_MODES, EXAM_MINUTES };
