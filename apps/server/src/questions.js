/**
 * What a participant may see of a question, and what may be done with their
 * answer to it.
 *
 * Shared by the two ways a quiz runs: in a live quiz the whole room is on one
 * question (Room, in rooms.js), in an exam every student is on their own
 * (exam.js). Both must hide the same things and refuse the same answers, so
 * there is one copy of these rules.
 *
 * Every function takes the `order` in which the question's options were shown
 * to the participant: position i shows option order[i]. Participants name
 * options by position, which is all they know; everything stored and scored
 * is in authored indices. For an ordering question the authored order is the
 * correct one. `order` is null for a question without options.
 */
import {
  answerLengths, measuredLength, writtenOutAnswer
} from '@quizzy/core/short-answer.js';
import { invertOrder, isPermutation } from '@quizzy/core/ordering.js';

/**
 * How many times longer than its measured length a short answer may be as it
 * comes in. Generous, so that what the join page lets through always gets
 * here: a letter typed as a letter and two separate accents (Vietnamese "ệ")
 * is three characters before NFC composes it, and repeated spaces count too.
 */
export const RAW_ANSWER_FACTOR = 4;

const invalid = (error) => ({ valid: false, code: 'invalid_answer', error });

/**
 * Validate a participant-supplied answer to `question`.
 *
 * Participants are untrusted: `answer` arrives verbatim from a WebSocket
 * message and may be any JSON value. Everything downstream -- scoring, and in
 * particular the presenter's results view -- assumes a number for estimation
 * questions, an array of option indices for multiple-choice questions, a
 * string for short-answer questions, and for ordering questions the item
 * indices in the participant's order. This is the single choke point that
 * keeps those assumptions true, so answers are rejected rather than coerced.
 *
 * @param {object} question
 * @param {number[]|null} order
 * @param {*} answer
 * @returns {{valid: boolean, error?: string, code?: string, answer?: number|number[]|string}}
 *   `answer` in authored indices. `error` says what only a broken client sends.
 */
export function checkAnswer(question, order, answer) {
  if (question.type === 'estimation') {
    // Note: typeof NaN === 'number', hence the explicit isFinite check.
    // Without it, a NaN answer silently corrupts the ranking comparator.
    if (typeof answer !== 'number' || !Number.isFinite(answer)) {
      return invalid('Answer must be a finite number');
    }
    return { valid: true, answer };
  }

  if (question.type === 'multiple-choice') {
    if (!Array.isArray(answer)) return invalid('Answer must be an array of option indices');
    const optionCount = question.options.length;
    // An empty selection is legitimate ("I don't know"); it simply scores 0.
    if (answer.length > optionCount) return invalid('Answer selects more options than the question has');
    for (const index of answer) {
      if (!Number.isInteger(index) || index < 0 || index >= optionCount) {
        return invalid('Answer contains an invalid option index');
      }
    }
    // Positions in the list as this participant saw it, translated into
    // authored indices; then normalized, so that scoring and rendering see
    // a canonical value. Called with the raw answer every time, so this is
    // never applied twice.
    const authored = answer.map((position) => order[position]);
    return { valid: true, answer: [...new Set(authored)].sort((a, b) => a - b) };
  }

  if (question.type === 'short-answer') {
    if (typeof answer !== 'string') return invalid('Answer must be a string');
    // The join page enforces maxLength on the answer as measured (see
    // measuredLength()), which ignores repeated spaces and composes accents.
    // The raw bound only keeps a broken client from making the server
    // normalize a megabyte.
    const { maxLength } = answerLengths(question);
    if (answer.length > RAW_ANSWER_FACTOR * maxLength) return invalid('Answer is longer than any accepted answer');
    // Spacing collapsed, so that what the presenter sees is one line.
    const text = answer.replace(/\s+/g, ' ').trim();
    if (text === '') return invalid('Answer must not be empty');
    if (/\p{Cc}/u.test(text)) return invalid('Answer contains control characters');
    if (measuredLength(text) > maxLength) return invalid('Answer is longer than any accepted answer');
    return { valid: true, answer: text };
  }

  if (question.type === 'ordering') {
    // Translated like a multiple-choice answer, and as often: once.
    if (!Array.isArray(order) || !isPermutation(answer, order.length)) {
      return invalid('Answer must list every item exactly once');
    }
    return { valid: true, answer: answer.map((position) => order[position]) };
  }

  return invalid('Unsupported question type');
}

/**
 * A stored answer as the participant gave it, so that their page can show it
 * again. The same as what is stored, except that options and items are named
 * by where they were shown -- for an ordering question the authored order is
 * the correct one, never sent.
 *
 * @returns {number|number[]|string|null}
 */
export function shownAnswer(question, order, answer) {
  if (question.type === 'multiple-choice') {
    const shownAt = invertOrder(order);
    return answer.map((option) => shownAt[option]).sort((a, b) => a - b);
  }
  if (question.type !== 'ordering') return answer ?? null;
  if (!Array.isArray(answer) || !Array.isArray(order)) return null;
  const shownAt = invertOrder(order);
  return answer.map((item) => shownAt[item]);
}

/** The options as the participant sees them, or undefined if there are none. */
function shownOptions(question, order) {
  if (question.type !== 'multiple-choice' && question.type !== 'ordering') return question.options || undefined;
  return (Array.isArray(order) ? order : []).map((option) => question.options[option]);
}

/**
 * The question as participants may see it.
 *
 * Whitelisted, like answerFeedback(). It used to copy the question and remove
 * the answer fields, which meant every new question type had to remember to add
 * its own to that list -- and forgetting it would have sent the answers to
 * every phone in the room.
 */
export function publicQuestion(question, order) {
  return {
    type: question.type,
    text: question.text,
    options: shownOptions(question, order),
    timeLimit: question.timeLimit || undefined,
    // Derived from the accepted answers, never the answers themselves.
    ...(question.type === 'short-answer' ? answerLengths(question) : {})
  };
}

/**
 * How one participant did on a question, for their own results screen, except
 * for how an estimate did, which depends on the way it was scored; see
 * Room.getAnswerFeedback() and bandFeedback().
 *
 * Deliberately the minimum: the question itself (so it can be shown again),
 * the participant's own answer, and whether it was right.
 *
 * @param {object} question
 * @param {number[]|null} order
 * @param {{answer: *, acceptedByPresenter?: boolean}|undefined} submitted
 * @param {number} points
 */
export function answerFeedback(question, order, submitted, points) {
  const answered = submitted !== undefined;
  const feedback = {
    question: { type: question.type, text: question.text, options: shownOptions(question, order) },
    answered,
    answer: answered ? shownAnswer(question, order, submitted.answer) : null
  };
  if (question.type !== 'estimation') {
    feedback.isCorrect = answered && points > 0;
    // So the page can say why a verdict changed; see Room.setAnswerAccepted().
    if (submitted?.acceptedByPresenter === true) feedback.acceptedByPresenter = true;
  }
  return feedback;
}

/**
 * How an estimate that is scored in bands did: the band, never the distance or
 * its direction -- either of those, next to one's own answer, would give the
 * correct answer away. Which band is the best and which the widest, so the page
 * can say how good the estimate was and how far off one may be at most.
 *
 * @param {{within: number, points: number}[]} bands
 * @param {{within: number, points: number}|null} band the one it fell into
 */
export function bandFeedback(bands, band) {
  return {
    band: band ? band.within : null,
    points: band ? band.points : 0,
    bestBand: band === bands[0],
    widestBand: bands[bands.length - 1].within
  };
}

/**
 * The correct answer to a question, in the terms the participant knows it in.
 * Only for a quiz whose author set `showCorrectAnswers`, and only once nobody
 * can answer the question any more.
 *
 * @returns {object|null} null when the question has nothing to show.
 */
export function expectedAnswer(question, order) {
  if (question.type === 'multiple-choice') {
    const shownAt = invertOrder(order);
    const correct = (question.correctIndices || []).map((option) => shownAt[option]);
    return { correctIndices: correct.sort((a, b) => a - b) };
  }
  if (question.type === 'estimation') {
    const correct = Number(question.correctAnswer);
    return Number.isFinite(correct) ? { correctAnswer: correct } : null;
  }
  if (question.type === 'short-answer') {
    // Written out, not as authored: "[...]" is the author's notation.
    const accepted = (Array.isArray(question.acceptedAnswers) ? question.acceptedAnswers : [])
      .map(writtenOutAnswer)
      .filter((answer) => answer !== null);
    return accepted.length > 0 ? { acceptedAnswers: [...new Set(accepted)] } : null;
  }
  if (question.type === 'ordering') {
    // Like the participant's own answer (see shownAnswer()): positions in the
    // list as it was shown, here in the correct order.
    return Array.isArray(order) ? { order: invertOrder(order) } : null;
  }
  return null;
}
