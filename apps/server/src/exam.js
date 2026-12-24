/**
 * A student-driven exam (`"mode": "exam"`): every student works through the
 * questions alone, within one time limit.
 *
 * A live quiz has one open question for the whole room. An exam has one per
 * student, so each has a *lane*: the order they get the questions in, where they
 * are in it, and what they answered. Nobody can go back: an answer may be changed
 * until the student moves on, and is final from then on.
 *
 * A lane ends when its student says so, when the time is up, or when the
 * lecturer ends it -- and never opens again. The exam is over once every lane
 * has ended. Until then nothing in here says whether an answer is right: no
 * points are computed and no verdict is returned, not even to the server
 * (see Room.finishExam()). A correct answer that is never computed for a message
 * cannot end up in one.
 *
 * This module knows neither sockets nor names. Room keeps those, scores the
 * answers and writes the results; server.js passes messages.
 */
import { randomInt } from 'crypto';
import { matchesAcceptedAnswer } from '@quizzy/core/short-answer.js';
import { randomPermutation, shuffledOrder } from '@quizzy/core/ordering.js';
import { createOrderDealer, predecessorsOf } from '@quizzy/core/question-order.js';
import { checkAnswer, publicQuestion, shownAnswer } from './questions.js';

const MINUTE_MS = 60_000;

/**
 * The longest an exam may take for anybody, extra time included. A room closes
 * at the latest 12 hours after its exam began (see Room.isExpired()), so this
 * leaves two hours to look at the results and download them.
 */
export const MAX_TOTAL_MINUTES = 600;

/**
 * Seats per exam: everybody who joined, connected or not. A seat stays until
 * its student leaves, so sockets alone do not bound their number.
 */
export const MAX_SEATS = 1000;

/** People waiting for the lecturer to let them in, per exam. */
export const MAX_ADMISSION_REQUESTS = 50;

/** crypto's generator, for shuffledOrder(), which wants a number in [0, 1). */
const cryptoRandom = () => randomInt(2 ** 32) / 2 ** 32;

export class Exam {
  /** @param {object} quiz A quiz that passed the validator, with `mode: "exam"`. */
  constructor(quiz) {
    this.quiz = quiz;
    this.minutes = quiz.examMinutes;
    this.startedAt = null;
    // Minutes the lecturer added: for everybody, and for single students.
    this.extraForAll = 0;
    this.extraBySeat = new Map(); // participantId -> minutes
    this.lanes = new Map(); // participantId -> lane, see addLane()
    // Who asked to join once the exam was running; see server.js.
    this.admissions = new Map(); // requestId -> { id, name, ws }
    this.dealOrder = createOrderDealer(predecessorsOf(quiz.questions), randomInt);
  }

  get total() {
    return this.quiz.questions.length;
  }

  start(participantIds, now = Date.now()) {
    this.startedAt = now;
    for (const id of participantIds) this.addLane(id);
  }

  addLane(id) {
    this.lanes.set(id, {
      order: this.dealOrder(), // authored question indices, as this student gets them
      position: 0,
      shown: [], // position -> the order its options were shown in
      answers: new Map(), // authored question index -> { answer, correct?, acceptedByPresenter? }
      endedBy: null, // 'student', 'time' or 'lecturer'
      left: false
    });
  }

  /* ---------------------------------------------------------------- time */

  /** When the time is up for somebody without extra time of their own. */
  commonDeadline() {
    return this.startedAt + (this.minutes + this.extraForAll) * MINUTE_MS;
  }

  extraFor(id) {
    return this.extraBySeat.get(id) ?? 0;
  }

  deadlineOf(id) {
    return this.commonDeadline() + this.extraFor(id) * MINUTE_MS;
  }

  timeRemainingMs(id, now = Date.now()) {
    return Math.max(0, this.deadlineOf(id) - now);
  }

  /**
   * Give everybody (`id` null) or one student extra minutes: the total they have
   * from now on, not an addition, so that a slip can be corrected and a repeated
   * message changes nothing. Before the start as well as during the exam. Whoever
   * has ended stays ended -- which this can only tell once closeExpired(now) has
   * closed the lanes whose time is up; a timer may be late.
   *
   * @returns {string|null} an error code, or null if the extra time is set
   */
  setExtraMinutes(id, minutes, now = Date.now()) {
    if (!Number.isInteger(minutes) || minutes < 0) return 'exam_extra_invalid';
    if (id !== null && this.lanes.get(id)?.endedBy) return 'exam_extra_ended';

    const forAll = id === null ? minutes : this.extraForAll;
    const own = (seat) => (seat === id ? minutes : this.extraFor(seat));
    // Not those who have ended: nothing changes for them, whatever they had.
    const affected = id !== null ? [id]
      : [...this.lanes.keys(), ...this.extraBySeat.keys()].filter((seat) => !this.lanes.get(seat)?.endedBy);
    const longest = affected.reduce((most, seat) => Math.max(most, own(seat)), 0);
    if (this.minutes + forAll + longest > MAX_TOTAL_MINUTES) return 'exam_extra_invalid';

    if (this.startedAt !== null) {
      // Taking minutes back must not end anybody's exam on the spot.
      const used = (now - this.startedAt) / MINUTE_MS;
      const open = affected.filter((seat) => this.lanes.get(seat)?.endedBy === null);
      if (open.some((seat) => this.minutes + forAll + own(seat) <= used)) return 'exam_extra_past';
    }

    if (id === null) this.extraForAll = minutes;
    else this.extraBySeat.set(id, minutes);
    return null;
  }

  /** When the next lane's time is up, or null if there is nothing to wait for. */
  nextDeadline(now = Date.now()) {
    const deadlines = [];
    for (const [id, lane] of this.lanes) if (!lane.endedBy) deadlines.push(this.deadlineOf(id));
    // Past it nobody new can be let in; see isOver().
    if (this.admissions.size > 0 && now < this.commonDeadline()) deadlines.push(this.commonDeadline());
    return deadlines.length === 0 ? null : deadlines.reduce((a, b) => Math.min(a, b));
  }

  /* --------------------------------------------------------------- lanes */

  /** The order the options of a lane's question are shown in; drawn once. */
  shownOrder(lane, position) {
    if (lane.shown[position] === undefined) {
      const question = this.quiz.questions[lane.order[position]];
      lane.shown[position] = question.type === 'ordering'
        ? shuffledOrder(question.options.length, cryptoRandom)
        : question.type === 'multiple-choice'
          ? randomPermutation(question.options.length, randomInt)
          : null;
    }
    return lane.shown[position];
  }

  /**
   * What a student's page shows: their open question, and the answer the server
   * holds for it. `position` counts in this student's own order; where the
   * question stands in the quiz file is never sent, or "what did you answer to
   * number 7?" would work across the room.
   */
  view(id, now = Date.now()) {
    const lane = this.lanes.get(id);
    const index = lane.order[lane.position];
    const question = this.quiz.questions[index];
    const order = this.shownOrder(lane, lane.position);
    const saved = lane.answers.get(index);
    return {
      position: lane.position,
      totalQuestions: this.total,
      question: publicQuestion(question, order),
      yourAnswer: saved ? shownAnswer(question, order, saved.answer) : null,
      timeRemainingMs: this.timeRemainingMs(id, now)
    };
  }

  /**
   * Take the answer on a student's screen, or null for none.
   *
   * The page sends it whenever it changes, so that nothing is lost when a
   * battery dies or the time runs out. `position` says which question it is
   * for: an answer that crossed a change of question must not land on the next.
   *
   * @returns {'saved'|'over'|'moved'|'invalid'} 'over': this student's exam has
   *   ended or their time is up; 'moved': another question is open
   */
  save(id, position, answer, now = Date.now()) {
    const lane = this.lanes.get(id);
    if (!lane || lane.endedBy || now >= this.deadlineOf(id)) return 'over';
    if (position !== lane.position) return 'moved';

    const index = lane.order[position];
    if (answer === null || answer === undefined) {
      lane.answers.delete(index);
      return 'saved';
    }
    const checked = checkAnswer(this.quiz.questions[index], this.shownOrder(lane, position), answer);
    if (!checked.valid) return 'invalid';
    // Every question has a correct option, so "nothing selected" is no answer.
    if (Array.isArray(checked.answer) && checked.answer.length === 0) lane.answers.delete(index);
    else lane.answers.set(index, { answer: checked.answer });
    return 'saved';
  }

  /**
   * Take the final answer to the open question and move on to the next one.
   *
   * @returns {'next'|'over'|'moved'|'invalid'} 'moved' also after the last
   *   question, which only end() leaves
   */
  advance(id, position, answer, now = Date.now()) {
    const outcome = this.save(id, position, answer, now);
    if (outcome !== 'saved') return outcome;
    const lane = this.lanes.get(id);
    if (lane.position + 1 >= this.total) return 'moved';
    this.matchOpenAnswer(lane);
    lane.position++;
    return 'next';
  }

  /**
   * End a lane for good. From here on nothing changes its answers.
   *
   * @param {string} id
   * @param {'student'|'time'|'lecturer'} by
   */
  end(id, by) {
    const lane = this.lanes.get(id);
    if (!lane || lane.endedBy) return;
    this.matchOpenAnswer(lane);
    lane.endedBy = by;
  }

  /**
   * Compare a short answer with the accepted ones when the student leaves the
   * question, rather than all at once when the exam ends. The outcome stays in
   * the lane; nobody is told before everybody has ended.
   */
  matchOpenAnswer(lane) {
    const index = lane.order[lane.position];
    const question = this.quiz.questions[index];
    const record = lane.answers.get(index);
    if (record && question.type === 'short-answer') {
      record.correct = matchesAcceptedAnswer(question, record.answer);
    }
  }

  /** End every lane whose time is up; returns whose. */
  closeExpired(now = Date.now()) {
    const closed = [];
    for (const [id, lane] of this.lanes) {
      if (lane.endedBy || now < this.deadlineOf(id)) continue;
      this.end(id, 'time');
      closed.push(id);
    }
    return closed;
  }

  /**
   * Whether every student's exam has ended -- which is what makes it safe to
   * show results. Somebody still waiting to be let in holds that up, as long
   * as there is time left that they could be given.
   */
  isOver(now = Date.now()) {
    for (const lane of this.lanes.values()) if (!lane.endedBy) return false;
    return this.admissions.size === 0 || now >= this.commonDeadline();
  }

  /** Everybody's answers to one question, as Room.scoreQuestion() takes them. */
  answersTo(index) {
    const answers = new Map();
    for (const [id, lane] of this.lanes) {
      const record = lane.answers.get(index);
      if (record) answers.set(id, record);
    }
    return answers;
  }
}
