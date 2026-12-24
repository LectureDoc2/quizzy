/**
 * Student-driven exams (`"mode": "exam"`): every student alone, in an order of
 * their own, within one time limit.
 *
 * The rule everything here serves: nobody learns a correct answer, or whether
 * an answer of theirs was right, before every student's exam has ended. So the
 * integration tests listen in on every message any student gets, and check each
 * of them; see `student()`.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { WebSocket } from 'ws';
import { createHash, randomInt } from 'crypto';
import { Exam, MAX_ADMISSION_REQUESTS, MAX_SEATS, MAX_TOTAL_MINUTES } from '../src/exam.js';
import { ABSOLUTE_ROOM_TTL_MS, DETACHED_TTL_MS, EMPTY_ROOM_TTL_MS, Room, RoomManager } from '../src/rooms.js';
import { createQuizServer, QUIZ_FINISHED, SUPERSEDED_CLOSE_CODE } from '../src/server.js';
import { prepareQuiz } from '../src/quiz-pipeline.js';
import { PROTOCOL_VERSION } from '@lecturedoc2/quizzy/protocol';
import { loopbackHost, originFor } from './loopback.js';

const MINUTE = 60_000;

/* Every value that must not reach a student early is one that appears nowhere
   else, so that finding it in a message proves a leak. */
const QUESTIONS = [
  {
    type: 'multiple-choice',
    text: 'Which are layers?',
    options: ['Transport', 'Teleport', 'Network', 'Passport'],
    correctIndices: [0, 2],
    randomOrder: true,
    number: 9101
  },
  {
    type: 'estimation',
    text: 'How many?',
    correctAnswer: 424242,
    bands: [{ within: 7.25, points: 100 }, { within: 33.5, points: 40 }],
    number: 9102,
    after: 9101
  },
  { type: 'short-answer', text: 'What is it called?', acceptedAnswers: ['zebrafish', 'danio'], number: 9103 },
  { type: 'ordering', text: 'Sort them.', options: ['one', 'two', 'three', 'four'], number: 9104 }
];

const examQuiz = (overrides = {}) => ({
  title: 'Exam', mode: 'exam', examMinutes: 60, showCorrectAnswers: true, questions: QUESTIONS, ...overrides
});

const SECRETS = ['424242', 'zebrafish', 'danio', '9101', '9102', '9103', '9104', '7.25', '33.5',
  'correct', 'expected', 'feedback', 'points', '"score"', 'review', 'accepted', 'leaderboard', 'isCorrect'];

/** The authored index of the question a student sees. */
const indexOf = (question) => QUESTIONS.findIndex((q) => q.text === question.text);

/** The right answer to the question on a student's screen, in their terms. */
function rightAnswer(shown) {
  const question = QUESTIONS[indexOf(shown)];
  if (question.type === 'multiple-choice') {
    return question.correctIndices.map((i) => shown.options.indexOf(question.options[i]));
  }
  if (question.type === 'ordering') return question.options.map((option) => shown.options.indexOf(option));
  return question.type === 'estimation' ? question.correctAnswer : question.acceptedAnswers[0];
}

/* ------------------------------------------------------------- the lanes */

describe('Exam', () => {
  const started = (ids = ['a', 'b'], quiz = examQuiz()) => {
    const exam = new Exam(quiz);
    exam.start(ids, 0);
    return exam;
  };

  it('gives every student all questions, in an order that respects "after"', () => {
    const exam = started(Array.from({ length: 60 }, (_, i) => `s${i}`));
    const orders = [...exam.lanes.values()].map((lane) => lane.order);
    for (const order of orders) {
      assert.deepStrictEqual([...order].sort(), [0, 1, 2, 3]);
      assert.ok(order.indexOf(0) < order.indexOf(1));
    }
    // All twelve, five times each: neighbours should not have the same one.
    assert.strictEqual(new Set(orders.map(String)).size, 12);
  });

  it('draws the order of the options once per student', () => {
    const exam = started(['a']);
    const lane = exam.lanes.get('a');
    const first = exam.view('a', 0);
    assert.deepStrictEqual(exam.view('a', 0), first);
    assert.strictEqual(exam.shownOrder(lane, 0), exam.shownOrder(lane, 0));
  });

  it('takes an answer, replaces it, and forgets it when the student clears it', () => {
    const exam = started(['a']);
    const lane = exam.lanes.get('a');
    lane.order = [0, 1, 2, 3];
    assert.strictEqual(exam.view('a', 0).yourAnswer, null);
    assert.strictEqual(exam.save('a', 0, [1], 0), 'saved');
    assert.deepStrictEqual(exam.view('a', 0).yourAnswer, [1]);
    assert.strictEqual(exam.save('a', 0, [0, 2], 0), 'saved');
    assert.deepStrictEqual(exam.view('a', 0).yourAnswer, [0, 2]);
    // Nothing selected is no answer: every question has a correct option.
    assert.strictEqual(exam.save('a', 0, [], 0), 'saved');
    assert.strictEqual(lane.answers.size, 0);
    exam.save('a', 0, [1], 0);
    assert.strictEqual(exam.save('a', 0, null, 0), 'saved');
    assert.strictEqual(lane.answers.size, 0);
    exam.save('a', 0, [1], 0);
    assert.strictEqual(exam.save('a', 0, undefined, 0), 'saved');
    assert.strictEqual(lane.answers.size, 0);
  });

  it('refuses what is no answer, and keeps the one it has', () => {
    const exam = started(['a']);
    const lane = exam.lanes.get('a');
    lane.order = [0, 1, 2, 3];
    exam.save('a', 0, [1], 0);
    for (const answer of [[7], 'one', 3, {}, [0, 1, 2, 3, 0]]) {
      assert.strictEqual(exam.save('a', 0, answer, 0), 'invalid');
      assert.strictEqual(exam.advance('a', 0, answer, 0), 'invalid');
    }
    assert.strictEqual(lane.position, 0);
    assert.deepStrictEqual(exam.view('a', 0).yourAnswer, [1]);
  });

  it('never goes back to a question that is done', () => {
    const exam = started(['a']);
    const lane = exam.lanes.get('a');
    lane.order = [0, 1, 2, 3];
    assert.strictEqual(exam.advance('a', 0, [1], 0), 'next');
    // The same message again, as a double click sends it.
    assert.strictEqual(exam.advance('a', 0, [2], 0), 'moved');
    for (const position of [0, 2, -1, 1.5, '1', undefined, null]) {
      assert.strictEqual(exam.save('a', position, 5, 0), 'moved');
    }
    assert.strictEqual(lane.position, 1);
    assert.strictEqual(lane.answers.size, 1);
  });

  it('is not ended by going on from the last question', () => {
    const exam = started(['a']);
    for (let i = 0; i < 3; i++) assert.strictEqual(exam.advance('a', i, null, 0), 'next');
    assert.strictEqual(exam.advance('a', 3, null, 0), 'moved');
    assert.strictEqual(exam.lanes.get('a').endedBy, null);
  });

  it('changes nothing once it has ended', () => {
    const exam = started(['a']);
    const lane = exam.lanes.get('a');
    lane.order = [2, 0, 1, 3];
    exam.save('a', 0, 'danio', 0);
    exam.end('a', 'student');
    assert.strictEqual(lane.answers.get(2).correct, true);
    assert.strictEqual(exam.save('a', 0, 'shark', 0), 'over');
    assert.strictEqual(exam.advance('a', 0, 'shark', 0), 'over');
    exam.end('a', 'lecturer');
    assert.strictEqual(lane.endedBy, 'student');
    assert.strictEqual(lane.answers.get(2).answer, 'danio');
    exam.end('nobody', 'lecturer');
    assert.strictEqual(exam.save('nobody', 0, 1, 0), 'over');
  });

  it('takes nothing after the time is up, whether or not a timer has said so', () => {
    const exam = started(['a']);
    assert.strictEqual(exam.save('a', 0, null, 60 * MINUTE - 1), 'saved');
    assert.strictEqual(exam.save('a', 0, null, 60 * MINUTE), 'over');
    assert.deepStrictEqual(exam.closeExpired(60 * MINUTE - 1), []);
    assert.strictEqual(exam.isOver(60 * MINUTE), false);
    assert.deepStrictEqual(exam.closeExpired(60 * MINUTE), ['a', 'b'].filter((id) => exam.lanes.has(id)));
    assert.strictEqual(exam.isOver(60 * MINUTE), true);
    assert.strictEqual(exam.lanes.get('a').endedBy, 'time');
  });

  it('gives extra time to one student or to all', () => {
    const exam = started();
    assert.strictEqual(exam.nextDeadline(0), 60 * MINUTE);
    assert.strictEqual(exam.setExtraMinutes('a', 15, 0), null);
    assert.strictEqual(exam.deadlineOf('a'), 75 * MINUTE);
    assert.strictEqual(exam.deadlineOf('b'), 60 * MINUTE);
    assert.strictEqual(exam.setExtraMinutes(null, 5, 0), null);
    assert.strictEqual(exam.deadlineOf('a'), 80 * MINUTE);
    assert.strictEqual(exam.commonDeadline(), 65 * MINUTE);
    // The total, not an addition.
    assert.strictEqual(exam.setExtraMinutes(null, 5, 0), null);
    assert.strictEqual(exam.commonDeadline(), 65 * MINUTE);
    assert.deepStrictEqual(exam.closeExpired(65 * MINUTE), ['b']);
    assert.strictEqual(exam.isOver(65 * MINUTE), false);
    assert.strictEqual(exam.nextDeadline(65 * MINUTE), 80 * MINUTE);
    assert.strictEqual(exam.timeRemainingMs('a', 70 * MINUTE), 10 * MINUTE);
    assert.strictEqual(exam.timeRemainingMs('b', 70 * MINUTE), 0);
  });

  it('refuses extra time that makes no sense', () => {
    const exam = started();
    for (const minutes of [-1, 1.5, '5', NaN, Infinity, undefined, null, MAX_TOTAL_MINUTES]) {
      assert.strictEqual(exam.setExtraMinutes('a', minutes, 0), 'exam_extra_invalid');
      assert.strictEqual(exam.setExtraMinutes(null, minutes, 0), 'exam_extra_invalid');
    }
    // Together they may not exceed the longest exam either.
    assert.strictEqual(exam.setExtraMinutes('a', MAX_TOTAL_MINUTES - 60, 0), null);
    assert.strictEqual(exam.setExtraMinutes(null, 1, 0), 'exam_extra_invalid');
    exam.end('b', 'student');
    assert.strictEqual(exam.setExtraMinutes('b', 5, 0), 'exam_extra_ended');
  });

  it('does not count the extra time of those who have ended against the others', () => {
    const exam = started(['a', 'b'], examQuiz({ examMinutes: 480 }));
    exam.setExtraMinutes('a', 90, 0);
    assert.strictEqual(exam.setExtraMinutes(null, 45, 0), 'exam_extra_invalid', '615 minutes for one of them');
    exam.end('a', 'student');
    assert.strictEqual(exam.setExtraMinutes(null, 45, 0), null);
    assert.strictEqual(exam.deadlineOf('b'), 525 * MINUTE);
    assert.strictEqual(exam.lanes.get('a').endedBy, 'student');
  });

  it('takes extra time back only as long as that ends nobody\'s exam', () => {
    const exam = started();
    exam.setExtraMinutes('a', 30, 0);
    assert.strictEqual(exam.setExtraMinutes('a', 5, 65 * MINUTE), 'exam_extra_past');
    assert.strictEqual(exam.setExtraMinutes('a', 6, 65 * MINUTE), null);
  });

  it('can be given before the start', () => {
    const exam = new Exam(examQuiz());
    assert.strictEqual(exam.setExtraMinutes('a', 10, 0), null);
    exam.start(['a'], 0);
    assert.strictEqual(exam.deadlineOf('a'), 70 * MINUTE);
  });

  it('is held up by somebody waiting to be let in, until the time is up', () => {
    const exam = started(['a']);
    exam.admissions.set('x', { id: 'x', name: 'Late' });
    exam.end('a', 'student');
    assert.strictEqual(exam.isOver(1), false);
    assert.strictEqual(exam.nextDeadline(1), 60 * MINUTE);
    assert.strictEqual(exam.isOver(60 * MINUTE), true);
    // Never a deadline that has passed: a timer waiting for it would spin.
    assert.strictEqual(exam.nextDeadline(60 * MINUTE), null);
  });
});

/* --------------------------------------------------------------- the room */

describe('Room of an exam', () => {
  let room;
  const seats = (names) => names.map((name) => {
    const ws = { name };
    return { ws, ...room.addParticipant(ws, name) };
  });

  beforeEach(() => { room = new Room('EXAM22', 'x'.repeat(64), examQuiz()); });
  afterEach(() => room.clearExamTimers());

  it('records everything and shows no leaderboard, whatever the quiz says', () => {
    assert.strictEqual(room.recordMode(), 'all');
    assert.strictEqual(room.leaderboardMode(), 'none');
    assert.strictEqual(new Room('LIVE22', 'x'.repeat(64), { title: 'L', questions: QUESTIONS }).examInfo(), null);
  });

  it('starts once, for everybody who has joined, connected or not', () => {
    assert.strictEqual(room.startExam(), false);
    const [ann, ben] = seats(['Ann Archer', 'Ben Baker']);
    room.detachParticipant(ben.ws);
    assert.strictEqual(room.startExam(), true);
    assert.deepStrictEqual([...room.exam.lanes.keys()], [ann.id, ben.id]);
    const { startedAt } = room.exam;
    room.exam.end(ann.id, 'student');
    assert.strictEqual(room.startExam(startedAt + 5), false);
    assert.strictEqual(room.exam.startedAt, startedAt);
    assert.strictEqual(room.exam.lanes.get(ann.id).endedBy, 'student');
  });

  it('keeps a seat however long its student is away, until the exam is over', () => {
    const [ann, ben] = seats(['Ann Archer', 'Ben Baker']);
    const now = Date.now();
    room.startExam(now);
    const token = room.resumeTokenFor(ann.id);
    room.detachParticipant(ann.ws, now);
    const later = now + DETACHED_TTL_MS + MINUTE;
    assert.strictEqual(room.sweepDetached(later), 0);
    assert.strictEqual(room.reattachParticipant(token, { back: 1 }, later).participant.id, ann.id);
    // Hundreds of dropped connections evict nobody.
    for (const [ws] of room.participants) room.detachParticipant(ws, later);
    room.peakParticipants = 0;
    for (let i = 0; i < 40; i++) room.detached.set(`x${i}`, { participant: {}, detachedAt: later });
    room.enforceDetachedCap();
    assert.ok(room.detached.has(ann.id) && room.detached.has(ben.id));
    for (let i = 0; i < 40; i++) room.detached.delete(`x${i}`);
    for (let i = 0; i < 400; i++) room.resultRecords.set(`r${i}`, { name: `r${i}`, nameKey: `r${i}`, answers: [] });
    room.enforceResultRecordCap();
    assert.strictEqual(room.droppedResultRecords, 0);
  });

  it('gives those who are away the usual time to come back, counted from the end', () => {
    const [ann] = seats(['Ann Archer', 'Ben Baker']);
    const now = Date.now();
    room.startExam(now);
    const token = room.resumeTokenFor(ann.id);
    for (const [ws] of room.participants) room.detachParticipant(ws, now);
    const end = now + 60 * MINUTE;
    room.finishExam(end);
    assert.strictEqual(room.sweepDetached(end + DETACHED_TTL_MS - 1), 0);
    assert.strictEqual(room.isExpired(end + EMPTY_ROOM_TTL_MS - 1), false);
    assert.strictEqual(room.isExpired(end + EMPTY_ROOM_TTL_MS), true);
    assert.ok(room.reattachParticipant(token, {}, end + DETACHED_TTL_MS - 1));
  });

  it('does not close while it runs, even with nobody connected', () => {
    const [ann] = seats(['Ann Archer']);
    // Opened long before the exam, as somebody does who prepares the room early.
    room.createdAt -= 6 * 60 * MINUTE;
    const now = Date.now();
    room.startExam(now);
    room.detachParticipant(ann.ws, now);
    assert.strictEqual(room.isExpired(now + EMPTY_ROOM_TTL_MS + 1), false);
    assert.strictEqual(room.isExpired(now + MAX_TOTAL_MINUTES * MINUTE), false);
    assert.strictEqual(room.closesInMs(now), ABSOLUTE_ROOM_TTL_MS);
    assert.strictEqual(room.isExpired(now + ABSOLUTE_ROOM_TTL_MS), true);
  });

  it('has no result for anybody before it is over', () => {
    const [ann, ben] = seats(['Ann Archer', 'Ben Baker']);
    room.startExam();
    room.exam.end(ann.id, 'student');
    assert.strictEqual(room.getExamResult(ann.id), null);
    assert.ok(room.getLeaderboard().every((entry) => entry.score === 0));
    assert.deepStrictEqual(room.getStatistics().questions, []);
    room.finishExam();
    assert.strictEqual(room.getExamResult(ann.id).maxScore, 400);
    assert.strictEqual(room.exam.lanes.get(ben.id).endedBy, 'lecturer');
  });

  it('scores the answers given, and reviews the questions nobody got to', () => {
    const [ann, ben] = seats(['Ann Archer', 'Ben Baker']);
    room.startExam();
    room.exam.lanes.get(ann.id).order = [1, 0, 2, 3];
    room.exam.lanes.get(ben.id).order = [1, 0, 2, 3];
    // 10 % off: the second band.
    room.exam.advance(ann.id, 0, 424242 * 1.1);
    room.exam.save(ann.id, 1, rightAnswer(room.exam.view(ann.id).question));
    room.exam.save(ben.id, 0, 1);
    room.finishExam();

    const { score, maxScore, review } = room.getExamResult(ann.id);
    assert.deepStrictEqual({ score, maxScore }, { score: 140, maxScore: 400 });
    assert.deepStrictEqual(review.map((r) => r.answered), [true, true, false, false]);
    assert.deepStrictEqual(
      review[0], {
        question: { type: 'estimation', text: 'How many?', options: undefined },
        answered: true, answer: 424242 * 1.1, band: 33.5, points: 40, bestBand: false, widestBand: 33.5,
        expected: { correctAnswer: 424242 }
      }
    );
    assert.strictEqual(review[1].isCorrect, true);
    assert.deepStrictEqual(review[1].answer, review[1].expected.correctIndices);
    assert.deepStrictEqual(review[2].expected, { acceptedAnswers: ['zebrafish', 'danio'] });
    // The correct order, in terms of the order the items would have been shown in.
    assert.deepStrictEqual(
      review[3].expected.order.map((i) => review[3].question.options[i]), QUESTIONS[3].options
    );

    const statistics = room.getStatistics();
    assert.strictEqual(statistics.mode, 'exam');
    assert.strictEqual(statistics.examMinutes, 60);
    assert.deepStrictEqual(statistics.questions.map((q) => q.questionIndex), [0, 1, 2, 3]);
    const own = statistics.individualResults.find((r) => r.name === 'Ann Archer');
    assert.deepStrictEqual(own.answers.map((a) => [a.questionIndex, a.points]), [[0, 100], [1, 40]]);
    // Ben's estimate is off by more than the widest band.
    assert.strictEqual(room.getExamResult(ben.id).score, 0);
    assert.strictEqual(room.getExamResult(ben.id).review[0].band, null);
    // Shown in the order of the quiz file nowhere: the review keeps the student's.
    assert.deepStrictEqual(review.map((r) => indexOf(r.question)), [1, 0, 2, 3]);
  });

  it('says no more than the score in a quiz that does not show correct answers', () => {
    room = new Room('EXAM33', 'x'.repeat(64), examQuiz({ showCorrectAnswers: undefined }));
    const [ann] = seats(['Ann Archer']);
    room.startExam();
    room.finishExam();
    assert.deepStrictEqual(room.getExamResult(ann.id), { score: 0, maxScore: 400 });
  });

  it('lets the lecturer accept a short answer afterwards, and take that back', () => {
    const [ann, ben] = seats(['Ann Archer', 'Ben Baker']);
    room.startExam();
    for (const { id } of [ann, ben]) room.exam.lanes.get(id).order = [2, 0, 1, 3];
    room.exam.save(ann.id, 0, 'Zebra');
    room.exam.save(ben.id, 0, 'shark');
    assert.strictEqual(room.setExamAnswerAccepted(2, 'zebra', true), false, 'not while it runs');
    room.finishExam();
    assert.strictEqual(room.getExamResult(ann.id).score, 0);
    for (const index of [0, 9, -1, '2', undefined]) {
      assert.strictEqual(room.setExamAnswerAccepted(index, 'zebra', true), false);
    }
    assert.strictEqual(room.setExamAnswerAccepted(2, 'nobody wrote this', true), false);
    assert.strictEqual(room.setExamAnswerAccepted(2, 'zebra', true), true);
    assert.strictEqual(room.setExamAnswerAccepted(2, 'zebra', true), false, 'accepted already');
    assert.strictEqual(room.getExamResult(ann.id).score, 100);
    assert.strictEqual(room.getExamResult(ann.id).review[0].acceptedByPresenter, true);
    assert.strictEqual(room.getExamResult(ben.id).score, 0);
    assert.strictEqual(room.getLeaderboard()[0].score, 100);
    assert.strictEqual(room.getStatistics().questions.length, 4, 'scored again, not in addition');
    const own = room.getStatistics().individualResults.find((r) => r.name === 'Ann Archer');
    assert.strictEqual(own.answers[0].acceptedByPresenter, true);
    assert.strictEqual(room.setExamAnswerAccepted(2, 'zebra', false), true);
    assert.strictEqual(room.getExamResult(ann.id).score, 0);
  });

  it('counts retained work towards the seat limit, even after a departure', () => {
    const [ann] = seats(['Ann Archer']);
    room.startExam();
    for (let i = 1; i < MAX_SEATS; i++) room.exam.lanes.set(`s${i}`, {});
    room.leaveExam(ann.id);
    assert.equal(room.isFull(), true);
    assert.equal(room.examClosedTo('New Name'), 'room_full');
  });

  it('has a limited number of seats', () => {
    assert.strictEqual(room.isFull(), false);
    for (let i = 0; i < MAX_SEATS; i++) room.detached.set(`s${i}`, {});
    assert.strictEqual(room.isFull(), true);
    assert.strictEqual(new Room('LIVE22', 'x'.repeat(64), { title: 'L', questions: QUESTIONS }).isFull(), false);
  });

  it('survives a failing timer', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    seats(['Ann Archer']);
    room.onExamTime = () => { throw new Error('boom'); };
    room.startExam(Date.now() - 60 * MINUTE);
    room.scheduleExamTimer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(String(errors.mock.calls[0].arguments[0]), /closing exams in room EXAM22 failed/);
    // Without anybody to call, it does nothing.
    room.onExamTime = null;
    room.scheduleExamTimer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(errors.mock.callCount(), 1);
  });

  it('takes its timers with it when it is removed', () => {
    const manager = new RoomManager();
    const { room: managed } = manager.openRoom('y'.repeat(64), examQuiz());
    managed.addParticipant({}, 'Ann Archer');
    managed.startExam();
    assert.ok(managed.examTimer);
    manager.removeRoom(managed.roomId);
    assert.strictEqual(managed.examTimer, null);
    // Nothing to wait for once everybody has ended.
    managed.finishExam();
    managed.scheduleExamTimer();
    assert.strictEqual(managed.examTimer, null);
  });
});

/* ------------------------------------------------------------- the server */

/**
 * Every message a student may get while the exam runs, with all its fields. An
 * allow-list, since a leak can look like anything: the place of a question in
 * the quiz file, a rank, a number that says how many answers were right. A new
 * field belongs in here only if it says nothing about a correct answer, or
 * about anybody else.
 */
const KNOWN_FIELDS = {
  joined: ['participantId', 'roomId', 'quizTitle', 'resumeToken', 'recordsNamedResults', 'recordResults', 'consent', 'exam'],
  rejoined: ['participantId', 'roomId', 'quizTitle', 'state', 'answeredQuestions', 'recordsNamedResults', 'recordResults', 'consent', 'exam'],
  room_status: ['roomId', 'quizTitle', 'recordsNamedResults', 'recordResults', 'state', 'exam'],
  exam: ['minutes', 'showCorrectAnswers'],
  exam_question: ['position', 'totalQuestions', 'question', 'yourAnswer', 'timeRemainingMs'],
  question: ['text', 'options', 'answerLength', 'maxLength'],
  exam_saved: ['position', 'revision'],
  exam_time: ['minutes', 'timeRemainingMs'],
  exam_waiting: ['endedBy'],
  exam_left: [],
  admission_pending: ['roomId', 'quizTitle'],
  admission_refused: [],
  rejoin_failed: ['message'],
  error: ['code', 'message']
};

function hasOnlyKnownFields({ type, ...fields }) {
  const only = (object, known) => Object.keys(object).every((key) => known?.includes(key));
  const { type: kind, ...question } = fields.question ?? {};
  return only(fields, KNOWN_FIELDS[type])
    && only(fields.exam ?? {}, KNOWN_FIELDS.exam)
    && only(question, KNOWN_FIELDS.question)
    // The places of questions in the quiz file; there are none before the end.
    && !fields.answeredQuestions?.length;
}

describe('Exam over the wire', () => {
  let quizServer;
  let port;
  const host = loopbackHost();
  let sockets = [];
  let leaks = [];
  let quizCount = 0;

  before(async () => {
    quizServer = createQuizServer({
      prepareQuiz,
      examProgressMs: 5,
      heartbeatIntervalMs: 60_000,
      limits: { maxMessagesPerWindow: 5000, maxFailedAttemptsPerWindow: 500, maxRoomsPerIp: 500, maxSocketsPerIp: 2000 }
    });
    port = await quizServer.listen(0, host);
  });
  after(() => quizServer.close());
  beforeEach(() => { leaks = []; });
  afterEach(() => {
    for (const ws of sockets) ws.terminate();
    sockets = [];
    assert.deepStrictEqual(leaks, [], 'something reached a student too early');
  });

  async function connect(onMessage = () => {}) {
    const ws = new WebSocket(`${originFor('ws', host, port)}/ws`);
    sockets.push(ws);
    ws.inbox = [];
    ws.answers = new Set(); // what was sent over this connection as an answer
    ws.waiters = new Set();
    ws.on('message', (data) => {
      const message = JSON.parse(data);
      onMessage(message, String(data), ws);
      ws.inbox.push(message);
      for (const waiter of [...ws.waiters]) waiter();
    });
    ws.on('close', (code) => { ws.closeCode = code; for (const waiter of [...ws.waiters]) waiter(); });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    return ws;
  }

  /** The next message of a type; everything before it is dropped. */
  function take(ws, type, when = () => true) {
    return new Promise((resolve, reject) => {
      const look = () => {
        const at = ws.inbox.findIndex((m) => m.type === type && when(m));
        if (at === -1) return;
        clearTimeout(timer);
        ws.waiters.delete(look);
        resolve(ws.inbox.splice(0, at + 1)[at]);
      };
      const timer = setTimeout(() => {
        ws.waiters.delete(look);
        reject(new Error(`no ${type}; got ${JSON.stringify(ws.inbox).slice(0, 600)}`));
      }, 3000);
      ws.waiters.add(look);
      look();
    });
  }

  const closed = (ws) => ws.closeCode !== undefined
    ? Promise.resolve(ws.closeCode)
    : new Promise((resolve) => ws.once('close', resolve));

  const send = (ws, message) => {
    if ('answer' in message) ws.answers.add(JSON.stringify(message.answer));
    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...message }));
  };

  /** Everything sent before has been handled once this comes back. */
  async function settled(ws) {
    send(ws, { type: 'room_status', roomId: 'ZZZZZZ' });
    await take(ws, 'error', (m) => m.code === 'session_unavailable');
  }

  /**
   * A student's connection. Every message is checked: as long as anybody's exam
   * is running, nothing that says anything about a correct answer may be in it.
   * Students get their own answer back, which may well be right: that is no leak
   * if they sent it themselves, and one if it is anybody else's.
   */
  const student = (room) => connect((message, raw, ws) => {
    if (message.type === 'error' && message.code === 'session_unavailable') return;
    const over = room() ? room().exam.isOver() : false;
    if (over) return;
    const { yourAnswer, ...rest } = message;
    const text = ws.answers.has(JSON.stringify(yourAnswer)) ? JSON.stringify(rest) : raw;
    const found = SECRETS.filter((secret) => text.replace('"showCorrectAnswers"', '').includes(secret));
    if (found.length > 0 || !hasOnlyKnownFields(message)) leaks.push({ found, message });
  });

  async function open(overrides = {}) {
    const quiz = examQuiz({ title: `Exam ${++quizCount}`, ...overrides });
    const token = createHash('sha256').update(JSON.stringify(quiz)).digest('hex');
    const deck = await connect();
    send(deck, { type: 'create_room', presenterToken: token, quiz });
    const created = await take(deck, 'room_created');
    const control = await connect();
    send(control, { type: 'control_connect', presenterToken: token, roomId: created.roomId });
    const connected = await take(control, 'control_connected');
    const exam = {
      deck, control, created, connected, token, roomId: created.roomId,
      get room() { return quizServer.roomManager.getRoom(created.roomId); },
      connect: () => student(() => exam.room),
      async join(name) {
        const ws = await exam.connect();
        send(ws, { type: 'join_room', roomId: exam.roomId, name });
        const joined = await take(ws, 'joined');
        return { ws, joined, id: joined.participantId };
      },
      async start(...names) {
        const students = [];
        for (const name of names) students.push(await exam.join(name));
        send(control, { type: 'start_game' });
        await take(control, 'exam_started');
        for (const s of students) s.view = await take(s.ws, 'exam_question');
        return students;
      },
      /** As if `minutes` had passed since the exam began. */
      pass(minutes) {
        exam.room.exam.startedAt -= minutes * MINUTE;
        exam.room.scheduleExamTimer();
      },
      progress: (when) => take(control, 'exam_progress', when)
    };
    return exam;
  }

  const statusOf = (progress, id) => progress.participants.find((p) => p.id === id)?.status;

  it('takes two students from the lobby to their results', async () => {
    const exam = await open();
    assert.deepStrictEqual(exam.created.exam, { minutes: 60, showCorrectAnswers: true });
    assert.deepStrictEqual(exam.connected.exam, { minutes: 60, showCorrectAnswers: true });

    const visitor = await exam.connect();
    send(visitor, { type: 'room_status', roomId: exam.roomId });
    const status = await take(visitor, 'room_status');
    assert.deepStrictEqual(status.exam, { minutes: 60, showCorrectAnswers: true });
    assert.strictEqual(status.recordResults, 'all');

    send(exam.control, { type: 'start_game' });
    assert.strictEqual((await take(exam.control, 'error')).code, 'exam_no_participants');

    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    assert.deepStrictEqual(ann.joined.exam, { minutes: 60, showCorrectAnswers: true });
    // A second press starts nothing over.
    send(exam.control, { type: 'start_game' });

    for (let position = 0; position < 4; position++) {
      assert.strictEqual(ann.view.position, position);
      assert.strictEqual(ann.view.totalQuestions, 4);
      assert.ok(ann.view.timeRemainingMs > 59 * MINUTE);
      const answer = rightAnswer(ann.view.question);
      send(ann.ws, { type: 'exam_answer', position, answer, revision: position + 7 });
      assert.deepStrictEqual(await take(ann.ws, 'exam_saved'), { type: 'exam_saved', position, revision: position + 7 });
      if (position < 3) {
        send(ann.ws, { type: 'exam_next', position, answer });
        ann.view = await take(ann.ws, 'exam_question');
      } else {
        send(ann.ws, { type: 'exam_end', position, answer });
      }
    }
    assert.deepStrictEqual(await take(ann.ws, 'exam_waiting'), { type: 'exam_waiting', endedBy: 'student' });
    const during = await exam.progress((p) => statusOf(p, ann.id) === 'ended');
    assert.strictEqual(statusOf(during, ben.id), 'working');
    assert.strictEqual(during.state, 'exam');
    // The control view is often on the projector.
    assert.ok(!/zebrafish|Transport|score|answers/.test(JSON.stringify(during)));

    // No export and no accepting of answers while Ben is still at it.
    send(exam.control, { type: 'export_results' });
    assert.strictEqual((await take(exam.control, 'error')).code, 'exam_running');
    send(exam.control, { type: 'accept_answer', questionIndex: 2, answer: 'zebrafish' });

    send(ben.ws, { type: 'exam_end', position: 0, answer: null });
    const result = await take(ann.ws, 'game_ended');
    assert.strictEqual(result.exam, true);
    assert.strictEqual(result.score, 400);
    assert.strictEqual(result.review.length, 4);
    assert.ok(result.review.every((r) => r.points === 100 || r.isCorrect));
    assert.strictEqual(result.leaderboard, undefined);
    assert.ok(!JSON.stringify(result).includes('Ben Baker'));
    assert.strictEqual((await take(ben.ws, 'game_ended')).score, 0);

    const final = await take(exam.control, 'game_ended');
    assert.deepStrictEqual(final.leaderboard.map((e) => [e.name, e.score]), [['Ann Archer', 400], ['Ben Baker', 0]]);
    assert.strictEqual(final.statistics.individualResults.length, 2);
    send(exam.control, { type: 'export_results' });
    assert.strictEqual((await take(exam.control, 'results_export')).statistics.mode, 'exam');

    // Ending what has ended does nothing.
    const { questionStats } = exam.room;
    send(exam.control, { type: 'end_game' });
    await settled(exam.control);
    assert.strictEqual(exam.room.questionStats, questionStats);
  });

  it('waits for the last student, also for one whose connection is gone', async () => {
    const exam = await open();
    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    ben.ws.terminate();
    await exam.progress((p) => p.participants.some((s) => s.id === ben.id && !s.connected));
    send(ann.ws, { type: 'exam_end', position: 0, answer: null });
    await take(ann.ws, 'exam_waiting');
    await settled(ann.ws);
    assert.strictEqual(exam.room.state, 'exam');

    // Back again: the same question, the same answers, the same clock.
    const back = await exam.connect();
    send(back, { type: 'rejoin_room', roomId: exam.roomId, resumeToken: ben.joined.resumeToken });
    const rejoined = await take(back, 'rejoined');
    assert.deepStrictEqual(rejoined.exam, { minutes: 60, showCorrectAnswers: true });
    assert.deepStrictEqual(rejoined.answeredQuestions, []);
    assert.deepStrictEqual((await take(back, 'exam_question')).question, ben.view.question);
    back.terminate();
    await exam.progress((p) => p.participants.some((s) => s.id === ben.id && !s.connected));

    exam.pass(60);
    assert.strictEqual((await take(ann.ws, 'game_ended')).score, 0);
    // Whoever comes back now gets the results as well.
    const late = await exam.connect();
    send(late, { type: 'rejoin_room', roomId: exam.roomId, resumeToken: ben.joined.resumeToken });
    assert.strictEqual((await take(late, 'game_ended')).review.length, 4);
  });

  it('brings a student who is waiting back to waiting', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer', 'Ben Baker');
    send(ann.ws, { type: 'exam_end', position: 0, answer: null });
    await take(ann.ws, 'exam_waiting');
    ann.ws.terminate();
    const back = await exam.connect();
    send(back, { type: 'rejoin_room', roomId: exam.roomId, resumeToken: ann.joined.resumeToken });
    assert.strictEqual((await take(back, 'exam_waiting')).endedBy, 'student');
    // And nothing they send opens it again.
    send(back, { type: 'exam_answer', position: 0, answer: 1 });
    await take(back, 'exam_waiting');
    send(back, { type: 'exam_next', position: 0, answer: null });
    await take(back, 'exam_waiting');
    send(back, { type: 'exam_end', position: 0, answer: null });
    await take(back, 'exam_waiting');
    assert.strictEqual(exam.room.exam.lanes.get(ann.id).answers.size, 0);
  });

  it('ends an exam when its time is up, with the answer on the screen', async () => {
    const exam = await open();
    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    send(exam.control, { type: 'exam_extra_time', participantId: ben.id, minutes: 10 });
    assert.strictEqual((await take(ben.ws, 'exam_time')).minutes, 70);
    const answer = rightAnswer(ann.view.question);
    send(ann.ws, { type: 'exam_answer', position: 0, answer, revision: 1 });
    await take(ann.ws, 'exam_saved');
    exam.pass(60);
    assert.deepStrictEqual(await take(ann.ws, 'exam_waiting'), { type: 'exam_waiting', endedBy: 'time' });
    assert.ok(!ann.ws.inbox.some((m) => m.type === 'exam_time'), 'who got more time is nobody else\'s business');
    exam.pass(10);
    assert.strictEqual((await take(ben.ws, 'game_ended')).score, 0);
    assert.strictEqual((await take(ann.ws, 'game_ended')).score, 100);
  });

  it('takes nothing that arrives after the time, even before the timer has fired', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer', 'Ben Baker');
    clearTimeout(exam.room.examTimer);
    send(exam.control, { type: 'exam_extra_time', participantId: [...exam.room.exam.lanes.keys()][1], minutes: 5 });
    await exam.progress((p) => p.participants[1].extraMinutes === 5);
    clearTimeout(exam.room.examTimer);
    exam.room.exam.startedAt -= 60 * MINUTE;
    send(ann.ws, { type: 'exam_answer', position: 0, answer: rightAnswer(ann.view.question) });
    assert.strictEqual((await take(ann.ws, 'exam_waiting')).endedBy, 'time');
    assert.strictEqual(exam.room.exam.lanes.get(ann.id).answers.size, 0);
  });

  it('gives no more time to a student whose time was up, even before the timer has fired', async () => {
    for (const forAll of [false, true]) {
      const exam = await open();
      const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
      send(ann.ws, { type: 'exam_answer', position: 0, answer: rightAnswer(ann.view.question), revision: 1 });
      await take(ann.ws, 'exam_saved');
      send(exam.control, { type: 'exam_extra_time', participantId: ben.id, minutes: 10 });
      await take(ben.ws, 'exam_time');

      // Ann's time is up and Ben's is not; the timer is late.
      clearTimeout(exam.room.examTimer);
      exam.room.exam.startedAt -= 61 * MINUTE;
      send(exam.control, { type: 'exam_extra_time', participantId: forAll ? null : ann.id, minutes: 5 });
      if (forAll) assert.strictEqual((await take(ben.ws, 'exam_time')).minutes, 75);
      else assert.strictEqual((await take(exam.control, 'error')).code, 'exam_extra_ended');
      assert.deepStrictEqual(await take(ann.ws, 'exam_waiting'), { type: 'exam_waiting', endedBy: 'time' });

      send(ann.ws, { type: 'exam_answer', position: 0, answer: null });
      await take(ann.ws, 'exam_waiting');
      assert.ok(!ann.ws.inbox.some((m) => m.type === 'exam_time'));
      send(ben.ws, { type: 'exam_end', position: 0, answer: rightAnswer(ben.view.question) });
      assert.strictEqual((await take(ann.ws, 'game_ended')).score, 100, 'the last answer saved in time');
      assert.strictEqual((await take(ben.ws, 'game_ended')).score, 100);
    }
  });

  it('gives no more time once everybody\'s was up, even before the timer has fired', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer');
    clearTimeout(exam.room.examTimer);
    exam.room.exam.startedAt -= 60 * MINUTE;
    send(exam.control, { type: 'exam_extra_time', participantId: null, minutes: 5 });
    await take(ann.ws, 'game_ended');
    await take(exam.control, 'game_ended');
    assert.strictEqual(exam.room.state, 'ended');
    assert.strictEqual(exam.room.exam.extraForAll, 0);
  });

  it('puts a page right that is on another question, and refuses what is no answer', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer');
    send(ann.ws, { type: 'exam_next', position: 0, answer: null });
    const second = await take(ann.ws, 'exam_question');
    for (const type of ['exam_answer', 'exam_next', 'exam_end']) {
      send(ann.ws, { type, position: 0, answer: null });
      assert.strictEqual((await take(ann.ws, 'exam_question')).position, 1);
      send(ann.ws, { type, position: 1, answer: { no: 'answer' } });
      assert.strictEqual((await take(ann.ws, 'error')).code, 'invalid_answer');
    }
    assert.strictEqual(second.position, 1);
    assert.strictEqual(exam.room.exam.lanes.get(ann.id).endedBy, null);
  });

  it('lets a student leave for good', async () => {
    const exam = await open();
    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    const answer = rightAnswer(ann.view.question);
    send(ann.ws, { type: 'exam_end', position: 0, answer });
    await take(ann.ws, 'exam_waiting');
    send(ann.ws, { type: 'exam_leave' });
    await take(ann.ws, 'exam_left');
    await closed(ann.ws);
    assert.strictEqual(statusOf(await exam.progress((p) => statusOf(p, ann.id) === 'left'), ann.id), 'left');

    // Not with the token, not under the name -- not even with the lecturer's help.
    const back = await exam.connect();
    send(back, { type: 'rejoin_room', roomId: exam.roomId, resumeToken: ann.joined.resumeToken });
    await take(back, 'rejoin_failed');
    send(back, { type: 'join_room', roomId: exam.roomId, name: ' ann  ARCHER' });
    assert.strictEqual((await take(back, 'error')).code, 'exam_left');

    send(ben.ws, { type: 'exam_end', position: 0, answer: null });
    await take(ben.ws, 'game_ended');
    await settled(back);
    assert.ok(!back.inbox.some((m) => m.type === 'game_ended'));
    // Their answers count all the same.
    const { statistics } = await take(exam.control, 'game_ended');
    assert.strictEqual(statistics.individualResults.find((r) => r.name === 'Ann Archer').score, 100);

    // After the end too.
    send(ben.ws, { type: 'exam_leave' });
    await take(ben.ws, 'exam_left');
    assert.strictEqual(exam.room.getParticipantCount(), 0);
  });

  it('ends the exam when the last student leaves in the middle of it', async () => {
    const exam = await open();
    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    send(ann.ws, { type: 'exam_end', position: 0, answer: null });
    await take(ann.ws, 'exam_waiting');
    send(ben.ws, { type: 'exam_leave' });
    await take(ben.ws, 'exam_left');
    await take(ann.ws, 'game_ended');
    assert.ok(!ben.ws.inbox.some((m) => m.type === 'game_ended'));
  });

  it('finishes when the last student leaves with a device transfer pending', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer');
    const other = await exam.connect();
    send(other, { type: 'join_room', roomId: exam.roomId, name: 'Ann Archer' });
    await take(other, 'admission_pending');
    send(ann.ws, { type: 'exam_leave' });
    await take(ann.ws, 'exam_left');
    assert.equal((await take(other, 'error')).code, 'exam_left');
    await take(exam.control, 'game_ended');
    assert.equal(exam.room.state, 'ended');
  });

  it('lets a student leave the lobby, and come back under the same name', async () => {
    const exam = await open();
    const ann = await exam.join('Ann Archer');
    send(ann.ws, { type: 'exam_leave' });
    await take(ann.ws, 'exam_left');
    await exam.progress((p) => p.participants.length === 0);
    await exam.join('Ann Archer');
  });

  it('forgets the extra time of a student who leaves the lobby, not of one who is away', async () => {
    const exam = await open({ examMinutes: 480 });
    const [ann, ben, cem] = [await exam.join('Ann Archer'), await exam.join('Ben Baker'), await exam.join('Cem Cook')];
    for (const { id } of [ann, cem]) send(exam.control, { type: 'exam_extra_time', participantId: id, minutes: 90 });
    await take(cem.ws, 'exam_time');
    send(exam.control, { type: 'exam_extra_time', participantId: ben.id, minutes: 30 });
    await take(ben.ws, 'exam_time');

    // Ben's phone is gone for a moment.
    ben.ws.close();
    await exam.progress((p) => p.participants.find(({ id }) => id === ben.id)?.connected === false);
    const back = await exam.connect();
    send(back, { type: 'rejoin_room', roomId: exam.roomId, resumeToken: ben.joined.resumeToken });
    assert.strictEqual((await take(back, 'rejoined')).exam.minutes, 510);

    const toAll = { type: 'exam_extra_time', participantId: null, minutes: 45 };
    send(exam.control, toAll);
    assert.strictEqual((await take(exam.control, 'error')).code, 'exam_extra_invalid', '615 minutes for two of them');
    send(ann.ws, { type: 'exam_leave' });
    await take(ann.ws, 'exam_left');
    send(exam.control, { type: 'kick_participant', participantId: cem.id });
    await take(cem.ws, 'kicked');
    send(exam.control, toAll);
    assert.strictEqual((await take(back, 'exam_time')).minutes, 555);
    assert.deepStrictEqual([...exam.room.exam.extraBySeat], [[ben.id, 30]]);
  });

  it('gives everybody more time, before and during the exam', async () => {
    const exam = await open();
    const ann = await exam.join('Ann Archer');
    send(exam.control, { type: 'exam_extra_time', participantId: null, minutes: 5 });
    assert.deepStrictEqual(await take(ann.ws, 'exam_time'), { type: 'exam_time', minutes: 65, timeRemainingMs: null });
    assert.strictEqual((await exam.progress((p) => p.extraMinutes === 5)).timeRemainingMs, null);
    send(exam.control, { type: 'start_game' });
    await take(ann.ws, 'exam_question');
    send(exam.control, { type: 'exam_extra_time', participantId: null, minutes: 20 });
    const time = await take(ann.ws, 'exam_time');
    assert.strictEqual(time.minutes, 80);
    assert.ok(time.timeRemainingMs > 79 * MINUTE && time.timeRemainingMs <= 80 * MINUTE);

    for (const [participantId, minutes, code] of [
      [null, -5, 'exam_extra_invalid'], ['nobody', 5, 'exam_extra_ended'], [undefined, 5, 'exam_extra_ended']
    ]) {
      send(exam.control, { type: 'exam_extra_time', participantId, minutes });
      assert.strictEqual((await take(exam.control, 'error')).code, code);
    }
    // A student cannot, of course.
    send(ann.ws, { type: 'exam_extra_time', participantId: null, minutes: 200 });
    await settled(ann.ws);
    assert.strictEqual(exam.room.exam.extraForAll, 20);

    send(exam.control, { type: 'end_game' });
    await take(ann.ws, 'game_ended');
    send(exam.control, { type: 'exam_extra_time', participantId: null, minutes: 100 });
    await settled(exam.control);
    assert.strictEqual(exam.room.exam.extraForAll, 20);
    assert.strictEqual(exam.room.state, 'ended');
  });

  it('lets nobody in once it is running, unless the lecturer does', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer');
    exam.pass(20);
    const late = await exam.connect();
    send(late, { type: 'join_room', roomId: exam.roomId, name: 'Late Lana' });
    const pending = await take(late, 'admission_pending');
    assert.deepStrictEqual(Object.keys(pending).sort(), ['quizTitle', 'roomId', 'type']);
    const { admissions: [request] } = await exam.progress((p) => p.admissions.length === 1);
    assert.deepStrictEqual({ ...request, id: '' }, { id: '', name: 'Late Lana', seat: 'new' });

    // Waiting, they are nobody yet.
    send(late, { type: 'exam_answer', position: 0, answer: null });
    send(late, { type: 'exam_leave' });
    send(late, { type: 'join_room', roomId: exam.roomId, name: 'Late Lena' });
    assert.strictEqual((await take(late, 'error')).code, 'already_joined');
    const other = await exam.connect();
    send(other, { type: 'join_room', roomId: exam.roomId, name: 'LATE lana' });
    assert.strictEqual((await take(other, 'error')).code, 'name_taken');

    // Ann is done; the results still have to wait for the request to be settled.
    send(ann.ws, { type: 'exam_end', position: 0, answer: null });
    await take(ann.ws, 'exam_waiting');

    // Only the presenter can let them in.
    send(ann.ws, { type: 'admit_participant', requestId: request.id, seat: 'new' });
    send(exam.control, { type: 'admit_participant', requestId: 'a_unknown', seat: 'new' });
    send(exam.control, { type: 'admit_participant', requestId: request.id, seat: 'away' });
    await settled(exam.control);
    assert.strictEqual(exam.room.exam.lanes.size, 1);
    send(exam.control, { type: 'admit_participant', requestId: request.id, seat: 'new' });
    const joined = await take(late, 'joined');
    const view = await take(late, 'exam_question');
    assert.ok(view.timeRemainingMs <= 40 * MINUTE, 'only the time that is left');
    assert.strictEqual(joined.exam.minutes, 60);
    send(late, { type: 'exam_end', position: 0, answer: null });
    await take(ann.ws, 'game_ended');
    await take(late, 'game_ended');
  });

  it('continues the seat of a student who has lost it, on the lecturer\'s word', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer', 'Ben Baker');
    send(ann.ws, { type: 'exam_next', position: 0, answer: rightAnswer(ann.view.question) });
    const second = await take(ann.ws, 'exam_question');

    // Another phone, while the first is still connected.
    const phone = await exam.connect();
    send(phone, { type: 'join_room', roomId: exam.roomId, name: 'Ann Archer' });
    await take(phone, 'admission_pending');
    const { admissions: [request] } = await exam.progress((p) => p.admissions.length === 1);
    assert.strictEqual(request.seat, 'connected');
    send(exam.control, { type: 'admit_participant', requestId: request.id, seat: 'connected' });
    const joined = await take(phone, 'joined');
    assert.strictEqual(joined.participantId, ann.id);
    assert.notStrictEqual(joined.resumeToken, ann.joined.resumeToken);
    const view = await take(phone, 'exam_question');
    assert.deepStrictEqual({ ...view, timeRemainingMs: 0 }, { ...second, timeRemainingMs: 0 });
    assert.strictEqual(await closed(ann.ws), SUPERSEDED_CLOSE_CODE);
    // The first phone cannot take it back.
    const first = await exam.connect();
    send(first, { type: 'rejoin_room', roomId: exam.roomId, resumeToken: ann.joined.resumeToken });
    await take(first, 'rejoin_failed');

    // Away, and then with an exam that has ended: still the same seat.
    phone.terminate();
    send(first, { type: 'join_room', roomId: exam.roomId, name: 'Ann Archer' });
    let { admissions } = await exam.progress((p) => p.admissions[0]?.seat === 'away');
    send(exam.control, { type: 'admit_participant', requestId: admissions[0].id, seat: 'away' });
    assert.strictEqual((await take(first, 'exam_question')).position, 1);
    send(first, { type: 'exam_end', position: 1, answer: null });
    await take(first, 'exam_waiting');
    first.terminate();
    const third = await exam.connect();
    send(third, { type: 'join_room', roomId: exam.roomId, name: 'Ann Archer' });
    ({ admissions } = await exam.progress((p) => p.admissions[0]?.seat === 'ended'));
    send(exam.control, { type: 'admit_participant', requestId: admissions[0].id, seat: 'ended' });
    await take(third, 'exam_waiting');
  });

  it('turns people away', async () => {
    const exam = await open();
    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    const ask = async (name) => {
      const ws = await exam.connect();
      send(ws, { type: 'join_room', roomId: exam.roomId, name });
      return ws;
    };
    const refused = await ask('Late Lana');
    await take(refused, 'admission_pending');
    const { admissions: [request] } = await exam.progress((p) => p.admissions.length === 1);
    send(exam.control, { type: 'refuse_participant', requestId: 'a_unknown' });
    send(exam.control, { type: 'refuse_participant', requestId: request.id });
    await take(refused, 'admission_refused');
    await closed(refused);

    // Somebody who gives up disappears from the list.
    const gone = await ask('Gone Gustav');
    await exam.progress((p) => p.admissions.length === 1);
    gone.terminate();
    await exam.progress((p) => p.admissions.length === 0);

    // No more than the control view can sensibly list.
    for (let i = 0; i < MAX_ADMISSION_REQUESTS; i++) {
      exam.room.exam.admissions.set(`a${i}`, { id: `a${i}`, name: `Bot ${i}`, ws: { close() {} } });
    }
    assert.strictEqual((await take(await ask('One Too Many'), 'error')).code, 'exam_admissions_full');
    exam.room.exam.admissions.clear();

    // Full: turned away at the door, and so is somebody who was already waiting.
    const waiting = await ask('Waiting Willi');
    await take(waiting, 'admission_pending');
    const admitted = [...exam.room.exam.admissions.keys()][0];
    for (let i = 0; i < MAX_SEATS; i++) exam.room.detached.set(`s${i}`, {});
    assert.strictEqual((await take(await ask('Full House'), 'error')).code, 'room_full');
    send(exam.control, { type: 'admit_participant', requestId: admitted, seat: 'new' });
    assert.strictEqual((await take(waiting, 'error')).code, 'room_full');
    await closed(waiting);
    for (let i = 0; i < MAX_SEATS; i++) exam.room.detached.delete(`s${i}`);

    // The common time is up, but Ben has more: nobody new, though Ben's seat is open.
    send(exam.control, { type: 'exam_extra_time', participantId: ben.id, minutes: 10 });
    await take(ben.ws, 'exam_time');
    const tooLate = await ask('Too Late');
    await take(tooLate, 'admission_pending');
    const again = await ask('Ben Baker');
    await take(again, 'admission_pending');
    exam.pass(60);
    await take(ann.ws, 'exam_waiting');
    assert.strictEqual((await take(tooLate, 'error')).code, 'exam_time_over');
    assert.strictEqual((await take(await ask('Even Later'), 'error')).code, 'exam_time_over');
    assert.strictEqual(exam.room.exam.admissions.size, 1);

    // Whoever is still waiting when it ends is told so.
    send(ben.ws, { type: 'exam_end', position: 0, answer: null });
    await take(ben.ws, 'game_ended');
    assert.strictEqual((await take(again, 'error')).message, QUIZ_FINISHED);
    assert.strictEqual((await take(await ask('Long Gone'), 'error')).code, 'quiz_finished');
  });

  it('holds a full lobby to its number of seats', async () => {
    const exam = await open();
    for (let i = 0; i < MAX_SEATS; i++) exam.room.detached.set(`s${i}`, {});
    const ws = await exam.connect();
    send(ws, { type: 'join_room', roomId: exam.roomId, name: 'Full House' });
    assert.strictEqual((await take(ws, 'error')).code, 'room_full');
    exam.room.detached.clear();
  });

  it('removes a student without a trace on their screen, but not from the results', async () => {
    const exam = await open();
    const lobby = await exam.join('Cheeky Charlie');
    send(exam.control, { type: 'kick_participant', participantId: lobby.id });
    await take(lobby.ws, 'kicked');
    await exam.progress((p) => p.participants.length === 0);

    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    send(ben.ws, { type: 'exam_answer', position: 0, answer: rightAnswer(ben.view.question) });
    await take(ben.ws, 'exam_saved');
    send(exam.control, { type: 'kick_participant', participantId: ben.id });
    await take(ben.ws, 'kicked');
    await exam.progress((p) => statusOf(p, ben.id) === 'removed');
    send(exam.control, { type: 'exam_extra_time', participantId: ben.id, minutes: 5 });
    assert.strictEqual((await take(exam.control, 'error')).code, 'exam_extra_ended');

    // The name is free again, and whoever gets it starts from the beginning.
    const again = await exam.connect();
    send(again, { type: 'join_room', roomId: exam.roomId, name: 'Ben Baker' });
    const { admissions: [request] } = await exam.progress((p) => p.admissions.length === 1);
    assert.strictEqual(request.seat, 'new');
    send(exam.control, { type: 'admit_participant', requestId: request.id, seat: 'new' });
    assert.notStrictEqual((await take(again, 'joined')).participantId, ben.id);

    send(exam.control, { type: 'end_game' });
    await take(ann.ws, 'game_ended');
    const { leaderboard, statistics } = await take(exam.control, 'game_ended');
    assert.strictEqual(leaderboard.length, 2);
    const removed = statistics.individualResults.find((r) => r.removed);
    assert.strictEqual(removed.score, 100);
    assert.ok(!ben.ws.inbox.some((m) => m.type === 'game_ended'));
  });

  it('ends the exam when the last student working is removed', async () => {
    const exam = await open();
    const [ann, ben] = await exam.start('Ann Archer', 'Ben Baker');
    send(ann.ws, { type: 'exam_end', position: 0, answer: null });
    await take(ann.ws, 'exam_waiting');
    send(exam.control, { type: 'kick_participant', participantId: ben.id });
    await take(ann.ws, 'game_ended');
  });

  it('tells the students when the lecturer calls it off before the start', async () => {
    const exam = await open();
    const ann = await exam.join('Ann Archer');
    send(exam.control, { type: 'end_game' });
    assert.deepStrictEqual(await take(ann.ws, 'game_ended'), { type: 'game_ended', exam: true });
  });

  it('sends the results again when a short answer is accepted', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer');
    exam.room.exam.lanes.get(ann.id).order = [2, 0, 1, 3];
    send(ann.ws, { type: 'exam_end', position: 0, answer: 'zebra' });
    assert.strictEqual((await take(ann.ws, 'game_ended')).score, 0);
    await take(exam.control, 'game_ended');
    send(exam.control, { type: 'accept_answer', questionIndex: 2, answer: 'zebra' });
    const revised = await take(ann.ws, 'game_ended');
    assert.strictEqual(revised.score, 100);
    assert.strictEqual(revised.revised, true);
    assert.strictEqual((await take(exam.control, 'game_ended')).leaderboard[0].score, 100);
    send(exam.control, { type: 'accept_answer', questionIndex: 2, answer: 'zebra', accepted: false });
    assert.strictEqual((await take(ann.ws, 'game_ended')).score, 0);
  });

  it('knows no questions for the whole room', async () => {
    const exam = await open();
    const [ann] = await exam.start('Ann Archer');
    for (const type of ['end_question', 'next_question']) send(exam.control, { type });
    send(ann.ws, { type: 'submit_answer', answer: 1 });
    assert.strictEqual((await take(ann.ws, 'error')).code, 'no_open_question');
    await settled(exam.control);
    assert.strictEqual(exam.room.state, 'exam');
    assert.strictEqual(exam.room.currentQuestionIndex, -1);
    // Nor do the messages of an exam do anything in a live quiz.
    const live = await open({
      mode: undefined, examMinutes: undefined,
      questions: QUESTIONS.map(({ number, after: _after, ...question }) => question)
    });
    const ws = await connect();
    send(ws, { type: 'join_room', roomId: live.roomId, name: 'Live Liv' });
    await take(ws, 'joined');
    for (const type of ['exam_answer', 'exam_next', 'exam_end', 'exam_leave']) send(ws, { type, position: 0 });
    send(live.control, { type: 'exam_extra_time', participantId: null, minutes: 5 });
    send(live.control, { type: 'admit_participant', requestId: 'x' });
    send(live.control, { type: 'refuse_participant', requestId: 'x' });
    await settled(ws);
    await settled(live.control);
    assert.strictEqual(live.room.getParticipantCount(), 1);
    assert.ok(!ws.inbox.some((m) => m.type.startsWith('exam')));
  });

  it('survives a control view that cannot be updated', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const exam = await open();
    exam.room.getExamProgress = () => { throw new Error('boom'); };
    await exam.join('Ann Archer');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.match(String(errors.mock.calls[0].arguments[0]), /updating the control view of room .* failed/);
  });

  /**
   * A room of students who do whatever they like, in any order, with anything:
   * the leak check in `student()` listens in on all of it, and what somebody has
   * ended stays as it was.
   */
  it('gives nothing away, whatever the students do', async () => {
    const exam = await open();
    const students = await exam.start(...Array.from({ length: 12 }, (_, i) => `Student ${'ABCDEFGHIJKL'[i]}`));
    const frozen = new Map();
    const pick = (list) => list[randomInt(list.length)];
    for (let step = 0; step < 600 && exam.room.state === 'exam'; step++) {
      const s = pick(students);
      if (s.ws.readyState !== WebSocket.OPEN) continue;
      const lane = exam.room.exam.lanes.get(s.id);
      const position = pick([lane.position, lane.position, lane.position, 0, 1, 2, 3, -1, 99, null, '0']);
      const answer = pick([null, [0], [0, 1], [3, 2, 1, 0], [0, 1, 2, 3], 424242, 1, 'zebrafish', 'x', {}, -1e308, [], ['0']]);
      const type = pick([
        'exam_answer', 'exam_answer', 'exam_answer', 'exam_next', 'exam_next', 'exam_next',
        'submit_answer', 'export_results', 'get_participants', 'accept_answer', 'end_game', 'start_game',
        'next_question', 'end_question', 'exam_extra_time', 'control_connect', 'create_room', 'rejoin_room', 'join_room'
      ]);
      // Ending is rare, so that the room stays busy.
      const rare = randomInt(60);
      send(s.ws, {
        type: rare === 0 ? 'exam_end' : rare === 1 ? 'exam_leave' : type,
        position, answer, questionIndex: position, roomId: exam.roomId,
        name: 'Student C', participantId: null, minutes: 0, presenterToken: 'x'.repeat(64), resumeToken: 'nope'
      });
      if (step % 20 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        for (const [id, l] of exam.room.exam.lanes) {
          const now = JSON.stringify([...l.answers]);
          if (frozen.has(id)) assert.strictEqual(now, frozen.get(id), 'an ended exam changed');
          else if (l.endedBy) frozen.set(id, now);
        }
      }
    }
    send(exam.control, { type: 'end_game' });
    await take(exam.control, 'game_ended');
    for (const [id, answers] of frozen) {
      assert.strictEqual(JSON.stringify([...exam.room.exam.lanes.get(id).answers].map(([i, a]) => [i, a.answer])),
        JSON.stringify(JSON.parse(answers).map(([i, a]) => [i, a.answer])));
    }
  });
});
