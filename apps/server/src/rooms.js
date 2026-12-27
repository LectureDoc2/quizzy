import { createHash, randomBytes, randomInt } from 'crypto';
import { answerLengths, groupAnswers, ignoreSpacesAroundOf, matchesAcceptedAnswer, matchOf, normalizeAnswer } from '@quizzy/core/short-answer.js';
import { isIdentity, randomPermutation, shuffledOrder } from '@quizzy/core/ordering.js';
import {
  answerFeedback, bandFeedback, checkAnswer, expectedAnswer, publicQuestion, RAW_ANSWER_FACTOR, shownAnswer
} from './questions.js';
import { Exam, MAX_SEATS } from './exam.js';

/**
 * Room identifiers are read aloud and typed in by hand, so the alphabet omits
 * characters that are routinely confused on a projector: I/1, O/0, and the
 * lowercase forms entirely.
 */
const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_ID_LENGTH = 6;

/** How long a room that is still running may sit with nobody connected. */
const EMPTY_ROOM_TTL_MS = 90 * 60 * 1000; // 90 minutes

/**
 * How long a finished room is kept after its last connection goes away.
 *
 * Deliberately shorter than EMPTY_ROOM_TTL_MS above: once the last socket
 * closes, nothing can read the room again -- there is no room listing, no
 * persistence, and a process restart discards it anyway -- so a longer window
 * buys nothing and only widens the memory that an unauthenticated
 * `create_room` can pin down. An empty room that is still running is the
 * opposite case, and is what the ninety minutes above pay for: its presenter
 * is expected back. Fifteen minutes is enough for a presenter whose laptop
 * slept as the lecture broke up to reattach and export, and no longer. If the
 * final results need to outlive the lecture, export them from the control view
 * rather than holding participant data in RAM.
 */
const ENDED_ROOM_TTL_MS =
  Number(process.env.ENDED_ROOM_RETENTION_MINUTES || 15) * 60 * 1000;

/** Backstop: no room outlives this, whatever its state or connections. */
const ABSOLUTE_ROOM_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

/**
 * How long a participant whose connection dropped can still come back as
 * themselves -- same name, same score, same answers -- by presenting their
 * resume token.
 *
 * This is a data-protection knob as much as a memory one: for this long after
 * a socket closes, the name and score of somebody who is no longer connected
 * are still held in RAM. Fifteen minutes is enough to walk out of a wifi
 * shadow, reload a tab, or have an iOS tab discarded and restored, and it is
 * the same shape and default as ENDED_ROOM_RETENTION_MINUTES. The room's own
 * TTLs above remain the outer bound.
 */
const DETACHED_TTL_MS =
  Number(process.env.DETACHED_RETENTION_MINUTES || 15) * 60 * 1000;

/**
 * Detached participants are capped, so that a join-drop-join loop cannot grow
 * the map without bound inside the retention window. Sized relative to the
 * room's peak attendance -- a hall-wide wifi drop detaches everybody at once
 * and must not evict anybody -- with a floor for small rooms.
 */
const DETACHED_CAP_FACTOR = 3;
const DETACHED_CAP_MIN = 30;

/**
 * Points for the first, second and third place of an estimate in a live game;
 * every other place scores nothing. See Room.scoreQuestion().
 */
const ESTIMATION_POINTS = [100, 50, 25];

/**
 * Whether two estimates are equally close to the correct answer: the same
 * estimate, or the same distance from the other side.
 *
 * Not `===` on the two distances: in floating point, 0.2 and 0.4 are not
 * equally far from 0.3 (0.09999999999999998 vs. 0.10000000000000003). The
 * rounding error of a subtraction grows with its operands, not with its
 * result, so the tolerance is a few units in the last place of the largest
 * number involved -- far below any difference somebody could mean by typing
 * two different estimates.
 */
function equallyClose(a, b, correct) {
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(correct));
  // Halved near the end of the range, where a distance can be larger than the
  // largest double: 1e308 - -1e308 is Infinity, and Infinity - Infinity NaN.
  // Halving a number that large is exact.
  const k = scale > 2 ** 1000 ? 0.5 : 1;
  const gap = Math.abs(Math.abs(a * k - correct * k) - Math.abs(b * k - correct * k));
  return gap <= 8 * Number.EPSILON * scale * k;
}

/**
 * Whether `answer` is at most `within` percent off `correct`. Around zero,
 * where there is no relative error, only an exact answer is. Scores the bands
 * and counts the estimates within 10 % in the statistics.
 */
function isWithin(answer, correct, within) {
  if (correct === 0) return answer === 0;
  // The error relative to the correct answer: the difference divided by it,
  // which is exact to the last digit, so that two answers equally far off
  // land in the same band. Only a difference of two huge numbers overflows to
  // Infinity; then the quotient of answer and correct answer says how far off
  // it is (a quotient that overflows too is simply too far off). Never the
  // percentage of the correct answer: for a huge one that may overflow as
  // well, and Infinity <= Infinity would put any answer in the band; for a
  // tiny one it rounds, and the smallest double has no share smaller than
  // itself.
  const difference = Math.abs(answer - correct);
  const error = Number.isFinite(difference)
    ? difference / Math.abs(correct)
    : Math.abs(answer / correct - 1);
  // The tolerance keeps an answer of exactly 10 % off inside 10 %;
  // (92.4 - 84) / 84 is 0.10000000000000006 in floating point.
  return error <= (within / 100) * (1 + 1e-9);
}

/**
 * The sum of `values`, a non-empty list of finite numbers, rounded only once:
 * Shewchuk's algorithm, as in Python's math.fsum. Adding up in turn loses small
 * values next to large ones that later cancel (2 ** 54 - 2 ** 54 + 1 + 1 + 1
 * is 0 that way, and 3 here). Not finite when the sum, or a partial sum on the
 * way, overflows.
 */
function exactSum(values) {
  // Partials that add up to the exact sum so far, without overlapping bits.
  const partials = [];
  for (let x of values) {
    let i = 0;
    for (let y of partials) {
      if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x];
      const hi = x + y;
      const lo = y - (hi - x);
      if (lo) partials[i++] = lo;
      x = hi;
    }
    partials.length = i;
    partials.push(x);
  }
  // Added up from the largest, until a partial no longer fits into the sum.
  let n = partials.length - 1;
  let hi = partials[n];
  let lo = 0;
  while (n > 0) {
    const x = hi;
    const y = partials[--n];
    hi = x + y;
    lo = y - (hi - x);
    if (lo) break;
  }
  // The sum is halfway between two doubles and was rounded to the even one;
  // a smaller partial of the same sign says the exact sum lies beyond.
  if (n > 0 && ((lo < 0 && partials[n - 1] < 0) || (lo > 0 && partials[n - 1] > 0))) {
    const y = lo * 2;
    const x = hi + y;
    if (y === x - hi) hi = x;
  }
  return hi;
}

/**
 * The mean of `sorted`, a non-empty list of finite numbers in ascending order:
 * never Infinity, which JSON would turn into null, and never outside their
 * range, which rounding the quotient can do.
 */
function meanOf(sorted) {
  const n = sorted.length;
  let mean = exactSum(sorted) / n;
  // Only estimates near the largest double get here. Each is divided first,
  // by twice their number, so that no partial sum can overflow; doubling the
  // result may, to an Infinity of the right sign, which the clamp turns back.
  if (!Number.isFinite(mean)) mean = 2 * exactSum(sorted.map((v) => v / (2 * n)));
  return Math.min(sorted[n - 1], Math.max(sorted[0], mean));
}

/** Halfway between two finite numbers, even when their sum is not finite. */
function midpoint(a, b) {
  const sum = a + b;
  return Number.isFinite(sum) ? sum / 2 : a / 2 + b / 2;
}

/**
 * How a practice estimate scores when its question sets no bands of its own.
 * Estimation is otherwise ranked against the rest of the room, which alone is
 * meaningless -- the only estimate is always the closest -- so a practice game
 * scores the relative error instead, on the same 100/50/25 scale the ranking
 * uses. See Room.estimationBandsFor().
 */
const PRACTICE_ESTIMATION_BANDS = [
  { within: 10, points: 100 },
  { within: 25, points: 50 },
  { within: 50, points: 25 }
];

/**
 * The first of `bands` an estimate falls into, or null when it is further off
 * than the widest one. A correct answer of zero has no relative error, so only
 * an exact answer scores there (the validator refuses bands of the author's
 * own on such a question; practice's defaults still meet it).
 *
 * @param {number} answer
 * @param {number} correctAnswer
 * @param {{within: number, points: number}[]} [bands] ordered by `within`
 */
function estimationBand(answer, correctAnswer, bands = PRACTICE_ESTIMATION_BANDS) {
  const correct = Number(correctAnswer);
  if (!Number.isFinite(correct) || !Number.isFinite(answer)) return null;
  return bands.find((band) => isWithin(answer, correct, band.within)) ?? null;
}

/**
 * How many distinct answers to a short-answer question the export lists; the
 * rest are only counted. The frequent ones are the interesting ones -- the
 * right answer and the common misconceptions -- and a hall typing free text
 * should not grow the statistics without bound.
 */
const SHORT_ANSWER_GROUPS_IN_EXPORT = 20;

/**
 * A quiz that records all answers keeps a record per participant for the
 * export, and keeps it after the participant has gone (see
 * Room.resultRecords). Capped like the detached participants, so that joining,
 * answering and leaving in a loop cannot grow the room without bound; sized far
 * above what a hall produces, because what the cap evicts is somebody's grade.
 */
const RESULT_RECORDS_CAP_FACTOR = 10;
const RESULT_RECORDS_CAP_MIN = 300;

/**
 * The form two names are compared in where names must be unique: case and
 * spacing do not make "Max  Müller" somebody other than "max müller".
 */
function nameKey(name) {
  return String(name).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

class Room {
  constructor(roomId, presenterToken, quiz) {
    this.roomId = roomId;
    this.presenterToken = presenterToken;
    this.quiz = quiz;
    this.participants = new Map(); // ws -> { name, id, answers: [], score }
    // Participants whose socket closed, kept for DETACHED_TTL_MS so that they
    // can come back as themselves. Insertion order is detach order, which is
    // what the cap evicts by. See detachParticipant().
    this.detached = new Map(); // participantId -> { participant, detachedAt }
    // The resume credential. Kept here rather than on the participant record,
    // because that record is what leaderboards and participant lists are built
    // from -- a token stored on it would be one careless spread away from being
    // broadcast to the whole room. participantId cannot double as the
    // credential for exactly that reason: it *is* broadcast.
    this.resumeTokens = new Map(); // resumeToken -> participantId
    this.resumeTokenById = new Map(); // participantId -> resumeToken
    this.peakParticipants = 0;
    this.state = 'lobby'; // lobby, question, results, ended; an exam: lobby, exam, ended
    // A student-driven exam: where every student is, and their time. Null in
    // any other quiz. See exam.js.
    this.exam = quiz.mode === 'exam' ? new Exam(quiz) : null;
    // Exam only: when the next student's time is up, and the pending update of
    // the control view. The transport layer says what to do then.
    this.examTimer = null;
    this.onExamTime = null; // callback() -> void
    this.progressTimer = null;
    this.currentQuestionIndex = -1;
    this.currentQuestionStartTime = null;
    this.currentAnswers = new Map(); // participantId -> { answer, timestamp, correct?, acceptedByPresenter? }
    // Ordering questions only: the order the participants see the items in,
    // as authored item indices -- position i shows item currentOrder[i]. On
    // the room rather than the question, because practice quizzes are frozen
    // and shared; kept until the next question starts, so that a rejoin and
    // the results show the same order. See ordering.js.
    this.currentOrder = null;
    // Multiple-choice questions only: the order each participant sees the
    // options in, as authored option indices, when the question sets
    // `randomOrder: true`. Per participant, so that a glance at the
    // neighbour's screen says nothing; dropped with the participant. See
    // optionOrderFor().
    this.optionOrders = new Map(); // participantId -> number[]
    this.presenterWss = new Set();
    this.createdAt = Date.now();
    // When the first question was put up, and the name the presenter started
    // the session under (typically the course). Both only label the results
    // export; see getStatistics().
    this.startedAt = null;
    this.sessionName = '';
    this.questionTimer = null;
    // The server enables grace for live rooms only. While closing, the room
    // stays in 'question' to collect messages already on their way.
    this.answerGracePeriodMs = 0;
    this.answerCutoff = null;
    this.onAutoEnd = null; // callback(results) -> void
    // Timestamp at which the room last became connectionless, or null while
    // anybody is still connected. Drives expiry; see RoomManager.sweep().
    this.emptySince = this.createdAt;
    // Aggregate per-question statistics, appended as each question closes.
    // See recordQuestionStatistics() for why this is not derived at the end.
    this.questionStats = [];
    // A practice game is one student and no presenter: the server moves it on
    // by itself. See RoomManager.openPracticeRoom().
    this.practice = false;
    // Practice only: moves a practice game from a results screen to the next
    // question. Armed by the transport layer, which knows who is connected;
    // `advanceAt` is when it fires, for the countdown on the results screen.
    this.advanceTimer = null;
    this.advanceAt = null;
    // Names and final scores of the participants who agreed to be named in the
    // export, frozen when the game ends; null until then. See
    // snapshotNamedResults().
    this.namedResults = null;
    // Only in a quiz that records all answers: what the export will say about
    // each participant. Kept here rather than read off the participants at the
    // end, because a participant whose connection dropped is purged after
    // DETACHED_TTL_MS -- and must not vanish from a grade sheet for it.
    // participantId -> { name, nameKey, score, answers: [], removed? }
    this.resultRecords = new Map();
    // Records the cap evicted; reported in the export, never silently.
    this.droppedResultRecords = 0;
  }

  /**
   * What this room records about its participants for the lecturer's export:
   * 'none', 'named' (name and final score of those who consent) or 'all' (name
   * and every answer of everybody, for grading). Only a live quiz whose author
   * opted in records anything; a practice game has no lecturer and no export.
   * An exam always records everything.
   */
  recordMode() {
    if (this.practice) return 'none';
    if (this.exam) return 'all';
    const mode = this.quiz.recordResults;
    return mode === 'named' || mode === 'all' ? mode : 'none';
  }

  /**
   * Whether this room asks its participants for consent to be named in the
   * export.
   */
  recordsNamedResults() {
    return this.recordMode() === 'named';
  }

  /**
   * Whether this room records every answer of every participant. Nobody is
   * asked: the join page says so before anybody joins.
   */
  recordsAllResults() {
    return this.recordMode() === 'all';
  }

  /**
   * What a participant is told about how everybody stands: 'complete' (the
   * leaderboard), 'rank-only' (their own score and place) or 'none' (their own
   * score). The presenter always sees the leaderboard. A practice game's board
   * has only its one student on it.
   */
  leaderboardMode() {
    if (this.practice) return 'complete';
    if (this.exam) return 'none';
    const mode = this.quiz.leaderboard;
    return mode === 'rank-only' || mode === 'none' ? mode : 'complete';
  }

  /** Whether a participant's feedback names the correct answer. */
  showsCorrectAnswers() {
    return this.quiz.showCorrectAnswers === true;
  }

  /**
   * The bands an estimation question is scored by, or null when it is ranked
   * instead. The author's own bands, in any kind of room; otherwise, in a
   * practice game, PRACTICE_ESTIMATION_BANDS -- one student has nobody to be
   * ranked against. A live quiz without bands ranks the estimates, as it
   * always has; a quiz that records all answers cannot get here without
   * bands (see quiz-validator.js).
   */
  estimationBandsFor(question) {
    if (Array.isArray(question.bands)) return question.bands;
    return this.practice ? PRACTICE_ESTIMATION_BANDS : null;
  }

  /**
   * Whether somebody in this room already goes by `name`. Only a room that
   * records all answers cares: there a name is what a grade is filed under,
   * and it stays taken for the whole quiz -- also while its participant is
   * away -- until the presenter removes the entry (see
   * markResultRecordRemoved()).
   */
  isNameTaken(name) {
    return this.recordsAllResults() && this.participantIdFor(name) !== null;
  }

  /** Whose name this is in a room that records all answers, or null. */
  participantIdFor(name) {
    const key = nameKey(name);
    for (const [id, record] of this.resultRecords) {
      if (!record.removed && record.nameKey === key) return id;
    }
    return null;
  }

  /** Number of live sockets attached to this room, presenter included. */
  connectionCount() {
    return this.participants.size + this.presenterWss.size;
  }

  /**
   * Recompute the "empty since" marker. Called after every attach/detach: the
   * clock starts when the last socket leaves and is cleared when one returns.
   */
  updateEmptySince(now = Date.now()) {
    if (this.connectionCount() > 0) {
      this.emptySince = null;
    } else if (this.emptySince === null) {
      this.emptySince = now;
    }
  }

  /**
   * How long until this room closes at the latest, in milliseconds: the
   * backstop ABSOLUTE_ROOM_TTL_MS, counted from when it was opened. It closes
   * sooner only if nobody is connected for long enough -- which cannot happen
   * while the control window that shows this is open.
   *
   * An exam counts from its start: a room opened in the morning must not close
   * in the middle of the afternoon's exam.
   */
  closesInMs(now = Date.now()) {
    const since = this.exam && this.startedAt !== null ? this.startedAt : this.createdAt;
    return Math.max(0, ABSOLUTE_ROOM_TTL_MS - (now - since));
  }

  /** True once this room may be discarded. */
  isExpired(now = Date.now()) {
    if (this.closesInMs(now) === 0) return true;
    if (this.emptySince === null) return false;
    // An exam goes on while nobody is connected, and ends when its time is up.
    if (this.state === 'exam') return false;
    // Nobody but its one student can ever reach a practice game, and their
    // resume token expires after DETACHED_TTL_MS; past that the room is dead
    // weight, whatever state it is in.
    const ttl = this.practice
      ? DETACHED_TTL_MS
      : this.state !== 'ended' ? EMPTY_ROOM_TTL_MS
        // An exam cannot be repeated because the lecturer's laptop was asleep
        // when it ended.
        : this.exam ? Math.max(ENDED_ROOM_TTL_MS, EMPTY_ROOM_TTL_MS) : ENDED_ROOM_TTL_MS;
    return now - this.emptySince >= ttl;
  }

  /**
   * @param {boolean} consent Whether the participant agreed to have their name
   *   and final score in the export. Only a literal `true` counts, and only in
   *   a room that asks; see recordsNamedResults().
   * @returns {object|null} The participant; null only in a room that records
   *   all answers, when the name is taken (see isNameTaken()).
   */
  addParticipant(ws, name, consent = false) {
    if (this.isNameTaken(name)) return null;
    const id = `p_${Date.now()}_${randomBytes(9).toString('base64url')}`;
    const participant = {
      id,
      name,
      score: 0,
      answers: [],
      consent: consent === true && this.recordsNamedResults()
    };
    this.participants.set(ws, participant);
    this.issueResumeToken(id);
    this.peakParticipants = Math.max(this.peakParticipants, this.participants.size);
    if (this.recordsAllResults()) {
      this.resultRecords.set(id, { name, nameKey: nameKey(name), score: 0, answers: [] });
      this.enforceResultRecordCap();
    }
    this.updateEmptySince();
    return participant;
  }

  issueResumeToken(participantId) {
    const resumeToken = randomBytes(32).toString('base64url');
    this.resumeTokens.set(resumeToken, participantId);
    this.resumeTokenById.set(participantId, resumeToken);
    return resumeToken;
  }

  /**
   * The secret that lets this participant reattach after a dropped connection.
   * Sent once, to its owner, in `joined`; never broadcast and never logged.
   */
  resumeTokenFor(participantId) {
    return this.resumeTokenById.get(participantId);
  }

  /**
   * Remove a participant for good: no record, no resume token, no way back.
   * For a deliberate exit; a dropped connection goes through
   * detachParticipant() instead.
   */
  removeParticipant(ws) {
    const participant = this.participants.get(ws);
    if (participant) {
      this.participants.delete(ws);
      this.forgetResumeToken(participant.id);
      this.optionOrders.delete(participant.id);
      this.updateEmptySince();
      return participant;
    }
    return null;
  }

  /**
   * A participant's socket closed: keep them, unconnected, so they can come
   * back with their score intact.
   *
   * Deleting the record here -- which is what used to happen -- made every
   * wifi hiccup cost the student their place in the quiz, irreversibly, even
   * though the page that could have reconnected was still loaded.
   *
   * Detached participants are deliberately absent from `participants`, so
   * everything that is about who is *present* -- the awaited-answer count that
   * auto-ends a question, the connection count that drives room expiry --
   * ignores them without further code. A question must never be held open for
   * somebody whose phone is in a lift.
   *
   * @returns {object|null} The participant, or null if `ws` was not one.
   */
  detachParticipant(ws, now = Date.now()) {
    const participant = this.participants.get(ws);
    if (!participant) return null;
    this.participants.delete(ws);
    this.detached.set(participant.id, { participant, detachedAt: now });
    this.enforceDetachedCap();
    this.updateEmptySince(now);
    return participant;
  }

  /**
   * Put the participant holding `resumeToken` back in the room, on `ws`.
   *
   * Normally they are found among the detached. They may instead still be
   * attached to an old socket that the server has not yet noticed is dead --
   * the heartbeat takes up to two intervals to give up on a half-open
   * connection -- or to another tab that holds the same token. Either way the
   * newest connection wins, and the caller is handed the superseded socket so
   * it can be closed.
   *
   * The record moves to the new socket *before* the caller closes the old one,
   * which matters: the old socket's close would otherwise detach the
   * participant who has just come back.
   *
   * @returns {{participant: object, supersededWs: object|null}|null} null when
   *   the token is unknown, expired, or not a string.
   */
  reattachParticipant(resumeToken, ws, now = Date.now()) {
    if (typeof resumeToken !== 'string') return null;
    const id = this.resumeTokens.get(resumeToken);
    if (id === undefined) return null;

    let participant = null;
    let supersededWs = null;
    const entry = this.detached.get(id);
    if (entry) {
      // Checked here as well as in the sweep, which runs only every few minutes.
      if (this.state !== 'exam' && now - entry.detachedAt >= DETACHED_TTL_MS) {
        this.purgeParticipant(id);
        return null;
      }
      this.detached.delete(id);
      participant = entry.participant;
    } else {
      for (const [oldWs, p] of this.participants) {
        if (p.id === id) {
          supersededWs = oldWs;
          participant = p;
          break;
        }
      }
      if (!participant) return null;
      this.participants.delete(supersededWs);
    }

    this.participants.set(ws, participant);
    this.peakParticipants = Math.max(this.peakParticipants, this.participants.size);
    this.updateEmptySince(now);
    return { participant, supersededWs };
  }

  /**
   * Forget a participant entirely, connected or not. A kick goes through here,
   * so that it cannot be undone by reconnecting.
   *
   * @returns {boolean} whether there was anybody to forget.
   */
  purgeParticipant(id) {
    let found = this.detached.delete(id);
    for (const [ws, p] of this.participants) {
      if (p.id === id) {
        this.participants.delete(ws);
        found = true;
        break;
      }
    }
    this.forgetResumeToken(id);
    // Their option order too: they can never come back to it, and a loop of
    // joins that each end in a purge must not grow the map until the next
    // question (see enforceDetachedCap()).
    this.optionOrders.delete(id);
    // And extra time given in the lobby of an exam. Nobody could take it back any
    // more, but it would limit what everybody else can get.
    if (this.exam && !this.exam.lanes.has(id)) this.exam.extraBySeat.delete(id);
    // Somebody who never answered leaves nothing to grade: their record goes
    // with them, and their name is free again. Except in an exam that has begun:
    // whoever took part is in the results, and nobody starts over by leaving.
    const record = this.resultRecords.get(id);
    const tookPart = record?.answers.length > 0 || this.exam?.lanes.has(id);
    if (record && !tookPart) this.resultRecords.delete(id);
    this.updateEmptySince();
    return found;
  }

  /**
   * The presenter removes a participant from a quiz that records all answers.
   *
   * Unlike everywhere else, a kick here does not forget: what the participant
   * answered so far stays in the export, marked as removed, because it may be
   * exactly what a later dispute is about. What the removal does is free the
   * name -- the way back in for somebody whose phone died and who cannot
   * present their resume token any more.
   *
   * @returns {boolean} whether there was a record to mark.
   */
  markResultRecordRemoved(id) {
    const record = this.resultRecords.get(id);
    if (!record || record.removed) return false;
    record.removed = true;
    return true;
  }

  resultRecordCap() {
    return Math.max(RESULT_RECORDS_CAP_MIN, RESULT_RECORDS_CAP_FACTOR * this.peakParticipants);
  }

  /**
   * Evict the oldest records of people who have left for good. Never one of
   * somebody who is in the room or may still come back, so an honest hall
   * cannot lose anything to this; and never silently -- see
   * getStatistics().
   */
  enforceResultRecordCap() {
    // Nobody joins a running exam without the lecturer, and no record of one
    // may go.
    if (this.state === 'exam') return;
    const cap = this.resultRecordCap();
    if (this.resultRecords.size <= cap) return;
    for (const id of this.resultRecords.keys()) {
      if (this.resultRecords.size <= cap) break;
      if (this.getParticipantById(id)) continue;
      this.resultRecords.delete(id);
      this.droppedResultRecords++;
    }
  }

  forgetResumeToken(id) {
    const token = this.resumeTokenById.get(id);
    if (token === undefined) return;
    this.resumeTokenById.delete(id);
    this.resumeTokens.delete(token);
  }

  /**
   * Drop detached participants who have been gone longer than the TTL. Not
   * while an exam is running: until their time is up everybody may come back to
   * theirs, whatever their phone did in between.
   */
  sweepDetached(now = Date.now()) {
    if (this.state === 'exam') return 0;
    const expired = [];
    for (const [id, entry] of this.detached) {
      if (now - entry.detachedAt >= DETACHED_TTL_MS) expired.push(id);
    }
    for (const id of expired) this.purgeParticipant(id);
    return expired.length;
  }

  detachedCap() {
    return Math.max(DETACHED_CAP_MIN, DETACHED_CAP_FACTOR * this.peakParticipants);
  }

  enforceDetachedCap() {
    if (this.state === 'exam') return; // bounded by MAX_SEATS instead
    const cap = this.detachedCap();
    while (this.detached.size > cap) {
      const oldest = this.detached.keys().next().value;
      this.purgeParticipant(oldest);
    }
  }

  getParticipantById(id) {
    for (const [, p] of this.participants) {
      if (p.id === id) return p;
    }
    // Somebody who answered and then dropped must still be scored for that
    // answer: endQuestion() credits points through this lookup.
    const entry = this.detached.get(id);
    return entry ? entry.participant : null;
  }

  /** Participants currently connected. Detached ones are not counted. */
  getParticipantCount() {
    return this.participants.size;
  }

  /** Participants whose connection dropped and who may still come back. */
  getReconnectingCount() {
    return this.detached.size;
  }

  /**
   * Everybody the presenter should know about, with whether they are
   * connected right now. Never includes the resume token.
   *
   * A room that records all answers also lists those who are gone for good
   * but left a record (`left: true`) -- their name is still taken, and this
   * list is where the presenter frees it -- and those the presenter removed
   * (`removed: true`).
   */
  getParticipantList() {
    const list = [];
    const listed = new Set();
    for (const [, p] of this.participants) {
      list.push({ id: p.id, name: p.name, score: p.score, connected: true });
      listed.add(p.id);
    }
    for (const [, { participant: p }] of this.detached) {
      list.push({ id: p.id, name: p.name, score: p.score, connected: false });
      listed.add(p.id);
    }
    for (const [id, record] of this.resultRecords) {
      if (listed.has(id)) continue;
      list.push({
        id,
        name: record.name,
        score: record.score,
        connected: false,
        left: true,
        ...(record.removed ? { removed: true } : {})
      });
    }
    return list;
  }

  /**
   * Give or withdraw consent to being named in the export. Allowed until the
   * game ends -- withdrawing must be as easy as agreeing -- and refused after,
   * because by then the lecturer may already hold the file.
   *
   * @returns {boolean} whether the participant's choice is now `consent`.
   */
  setConsent(participantId, consent) {
    if (typeof consent !== 'boolean') return false;
    if (!this.recordsNamedResults() || this.state === 'ended') return false;
    const participant = this.getParticipantById(participantId);
    if (!participant) return false;
    participant.consent = consent;
    return true;
  }

  addPresenter(ws) {
    this.presenterWss.add(ws);
    this.updateEmptySince();
  }

  removePresenter(ws) {
    this.presenterWss.delete(ws);
    this.updateEmptySince();
  }

  /* ---------------------------------------------------------------- exam */

  /** Whether two names are the same to a room where names are unique. */
  sameName(a, b) {
    return nameKey(a) === nameKey(b);
  }

  /** Whether this is somebody the lecturer can still do something about. */
  hasSeat(participantId) {
    const record = this.resultRecords.get(participantId);
    return record !== undefined && !record.removed;
  }

  /** Whether an exam has as many seats as it can hold. */
  isFull() {
    // A departure frees a connection but keeps the student's graded work.
    return this.exam !== null && Math.max(this.participants.size + this.detached.size, this.exam.lanes.size) >= MAX_SEATS;
  }

  /**
   * Start the exam for everybody who has joined, connected or not: a phone that
   * locked its screen in the lobby finds its exam when it is back. Only from the
   * lobby -- nothing ever starts an exam over.
   *
   * @returns {boolean} false if there is nobody to start it for, or it has begun
   */
  startExam(now = Date.now()) {
    const ids = [...this.participants.values()].map((p) => p.id).concat([...this.detached.keys()]);
    if (this.state !== 'lobby' || ids.length === 0) return false;
    this.startedAt = now;
    this.state = 'exam';
    this.exam.start(ids, now);
    this.scheduleExamTimer(now);
    return true;
  }

  /** Wait until the next student's time is up; see Exam.nextDeadline(). */
  scheduleExamTimer(now = Date.now()) {
    clearTimeout(this.examTimer);
    this.examTimer = null;
    const at = this.exam.nextDeadline(now);
    if (this.state !== 'exam' || at === null) return;
    this.examTimer = setTimeout(() => {
      // Runs with no caller to catch it, like the question timer; see
      // startQuestion().
      try {
        this.onExamTime?.();
      } catch (err) {
        console.error(`closing exams in room ${this.roomId} failed:`, err);
      }
    }, Math.max(0, at - now));
  }

  clearExamTimers() {
    clearTimeout(this.examTimer);
    clearTimeout(this.progressTimer);
    this.examTimer = null;
    this.progressTimer = null;
  }

  /**
   * Let somebody into the running exam who asked for it (see server.js), on
   * the lecturer's word.
   *
   * A new name gets a lane of its own, with the time everybody else has left. A
   * name that has a seat continues it -- same question, same clock -- on the new
   * connection, and gets a new resume token: the phone that held the seat before
   * must not be able to take it back.
   *
   * @returns {{participant: object, supersededWs: object|null}|null} null if
   *   there is nothing to let them into; see examClosedTo()
   */
  admitToExam({ name, ws }, now = Date.now()) {
    if (this.examClosedTo(name, now)) return null;
    const id = this.participantIdFor(name);
    if (id === null) {
      const participant = this.addParticipant(ws, name);
      this.exam.addLane(participant.id);
      return { participant, supersededWs: null };
    }
    this.forgetResumeToken(id);
    return this.reattachParticipant(this.issueResumeToken(id), ws, now);
  }

  /**
   * Why nobody can be let into the running exam under `name`, or null if the
   * lecturer may: an error code for the join page.
   */
  examClosedTo(name, now = Date.now()) {
    const id = this.participantIdFor(name);
    if (id !== null) return this.exam.lanes.get(id).left ? 'exam_left' : null;
    if (now >= this.exam.commonDeadline()) return 'exam_time_over';
    return this.isFull() ? 'room_full' : null;
  }

  /**
   * A student leaves the exam: it ends for them if it had not, and there is no
   * way back -- not to the seat, and not to the correct answers. What they
   * answered stays in the results.
   */
  leaveExam(participantId) {
    this.exam.end(participantId, 'student');
    this.exam.lanes.get(participantId).left = true;
    this.purgeParticipant(participantId);
  }

  /**
   * The exam is over for everybody: score it, and only now.
   *
   * Whoever is away gets the usual time to come back, counted from now: the
   * results they waited for did not exist before.
   */
  finishExam(now = Date.now()) {
    this.clearExamTimers();
    for (const id of this.exam.lanes.keys()) this.exam.end(id, 'lecturer');
    this.exam.admissions.clear();
    this.state = 'ended';
    this.scoreExam();
    for (const entry of this.detached.values()) entry.detachedAt = now;
    if (this.emptySince !== null) this.emptySince = now;
  }

  /**
   * Work out every score and statistic from the answers in the lanes. From
   * scratch each time, so that accepting a short answer afterwards (see
   * setExamAnswerAccepted()) cannot leave the two disagreeing.
   */
  scoreExam() {
    for (const record of this.resultRecords.values()) {
      record.score = 0;
      record.answers = [];
    }
    this.questionStats = [];
    this.quiz.questions.forEach((question, questionIndex) => {
      const submitted = this.exam.answersTo(questionIndex);
      const results = this.scoreQuestion(question, submitted);
      for (const [id, points] of results.scores) {
        const { answer, acceptedByPresenter } = submitted.get(id);
        const record = this.resultRecords.get(id);
        record.score += points;
        record.answers.push({ questionIndex, answer, points, ...(acceptedByPresenter ? { acceptedByPresenter } : {}) });
      }
      this.recordQuestionStatistics(question, results, {
        questionIndex, submitted, participantCount: this.exam.lanes.size
      });
    });
  }

  /**
   * Count a short answer as right after all, or take that back, once the exam is
   * over; like setAnswerAccepted(), but for any question.
   *
   * @returns {boolean} whether anything changed
   */
  setExamAnswerAccepted(questionIndex, answer, accepted) {
    const question = Number.isInteger(questionIndex) ? this.quiz.questions[questionIndex] : undefined;
    if (this.state !== 'ended' || question?.type !== 'short-answer') return false;
    if (!this.acceptAnswers(question, this.exam.answersTo(questionIndex), answer, accepted)) return false;
    this.scoreExam();
    return true;
  }

  /**
   * What a student is told once the exam is over for everybody: their score,
   * and in a quiz that shows correct answers every question again, in the order
   * they had them -- those they did not get to as well.
   *
   * Null before that, and for somebody without a lane: the lecturer closed the
   * room before the exam began. This is the one place an exam's correct answers
   * leave the room for a student, and it does not rely on being called at the
   * right time.
   */
  getExamResult(participantId) {
    const { exam } = this;
    const lane = exam.lanes.get(participantId);
    if (this.state !== 'ended' || !lane) return null;
    const record = this.resultRecords.get(participantId);
    const result = { score: record.score, maxScore: 100 * exam.total };
    if (!this.showsCorrectAnswers()) return result;

    const pointsFor = new Map(record.answers.map((a) => [a.questionIndex, a.points]));
    result.review = lane.order.map((questionIndex, position) => {
      const question = this.quiz.questions[questionIndex];
      const order = exam.shownOrder(lane, position);
      const submitted = lane.answers.get(questionIndex);
      const feedback = answerFeedback(question, order, submitted, pointsFor.get(questionIndex) || 0);
      if (question.type === 'estimation') {
        const band = submitted ? estimationBand(submitted.answer, question.correctAnswer, question.bands) : null;
        Object.assign(feedback, bandFeedback(question.bands, band));
      }
      feedback.expected = expectedAnswer(question, order);
      return feedback;
    });
    return result;
  }

  /** What a participant is told about the exam they are in, or null. */
  examInfo(participantId = null) {
    if (!this.exam) return null;
    return {
      minutes: this.exam.minutes + this.exam.extraForAll + this.exam.extraFor(participantId),
      showCorrectAnswers: this.showsCorrectAnswers()
    };
  }

  /** What letting somebody in under `name` means; see getExamProgress(). */
  seatFor(name) {
    const id = this.participantIdFor(name);
    if (id === null) return 'new';
    if (this.exam.lanes.get(id).endedBy) return 'ended';
    return this.detached.has(id) ? 'away' : 'connected';
  }

  /**
   * Where everybody is, for the control view. No question, no answer and no
   * score: the lecturer's screen is often the projector.
   */
  getExamProgress(now = Date.now()) {
    const { exam } = this;
    const running = this.state === 'exam';
    const connected = new Set([...this.participants.values()].map((p) => p.id));
    const participants = Array.from(this.resultRecords, ([id, record]) => {
      const lane = exam.lanes.get(id);
      return {
        id,
        name: record.name,
        connected: connected.has(id),
        status: record.removed ? 'removed'
          : lane?.left ? 'left'
            : lane?.endedBy ? 'ended'
              : lane ? 'working' : 'waiting',
        extraMinutes: exam.extraFor(id),
        ...(lane ? { position: lane.position } : {}),
        ...(lane && !lane.endedBy && running ? { timeRemainingMs: exam.timeRemainingMs(id, now) } : {})
      };
    });
    return {
      state: this.state,
      minutes: exam.minutes,
      extraMinutes: exam.extraForAll,
      totalQuestions: exam.total,
      timeRemainingMs: running ? Math.max(0, exam.commonDeadline() - now) : null,
      participants,
      // `seat` says what letting them in means: somebody new, or the seat of
      // somebody who is there already -- away, connected right now, or done.
      admissions: Array.from(exam.admissions.values(), ({ id, name }) => ({ id, name, seat: this.seatFor(name) }))
    };
  }

  /* ---------------------------------------------------------- live quizzes */

  startGame() {
    this.startedAt = Date.now();
    this.state = 'question';
    this.currentQuestionIndex = 0;
    this.startQuestion();
  }

  startQuestion() {
    this.currentAnswers = new Map();
    this.optionOrders = new Map();
    this.currentQuestionStartTime = Date.now();
    this.state = 'question';
    this.clearQuestionTimer();

    const question = this.getCurrentQuestion();
    this.currentOrder = question.type === 'ordering' ? shuffledOrder(question.options.length) : null;
    if (question.timeLimit > 0 && this.onAutoEnd) {
      this.scheduleQuestionTimer(question.timeLimit * 1000, () => this.closeQuestion());
    }
  }

  /**
   * Validate a participant-supplied answer against the *current* question; see
   * checkAnswer() in questions.js.
   *
   * A refusal's `code` is `no_open_question`, or `invalid_answer` for the
   * malformed answers that only a broken client sends; `error` says which.
   *
   * @param {*} answer
   * @param {string} [participantId] whose answer it is; decides the order the
   *   options of a multiple-choice question were shown in (optionOrderFor())
   * @param {number} [receivedAt] server time when the answer arrived
   * @returns {{valid: boolean, error?: string, code?: string, answer?: number|number[]|string}}
   */
  validateAnswer(answer, participantId, receivedAt = Date.now()) {
    if (this.state !== 'question' || (this.answerCutoff !== null && receivedAt >= this.answerCutoff)) {
      return { valid: false, code: 'no_open_question', error: 'No question is currently accepting answers' };
    }
    return checkAnswer(this.getCurrentQuestion(), this.shownOrderFor(participantId), answer);
  }

  /**
   * The order this participant sees the options of the current question in, or
   * null if it has none: their own for a multiple-choice question, everybody's
   * for an ordering question.
   */
  shownOrderFor(participantId) {
    return this.getCurrentQuestion()?.type === 'ordering' ? this.currentOrder : this.optionOrderFor(participantId);
  }

  /**
   * Take a participant's answer to the open question, or replace the one they
   * gave before.
   *
   * The last valid answer received before the cutoff wins. Scoring and
   * statistics wait for the grace period, even when everybody has answered.
   *
   * @returns {false|true|'replaced'} false if refused; 'replaced' if an
   *   earlier answer was replaced, which leaves the count of answers as it was
   */
  submitAnswer(participantId, answer, receivedAt = Date.now()) {
    if (this.state !== 'question') return false;

    // Validated here as well as at the transport layer, so that no caller can
    // place an unvalidated value into currentAnswers.
    const validation = this.validateAnswer(answer, participantId, receivedAt);
    if (!validation.valid) return false;
    answer = validation.answer;

    const replaced = this.currentAnswers.has(participantId);
    const record = { answer, timestamp: receivedAt };
    // Matched now rather than when the question closes: closing can happen in
    // a timer callback, and should not have to match a whole hall's answers.
    const question = this.getCurrentQuestion();
    if (question.type === 'short-answer') {
      record.correct = matchesAcceptedAnswer(question, answer);
    }
    this.currentAnswers.set(participantId, record);

    // A replacement leaves the same people waited for, so it can never be what
    // closes the question.
    if (replaced) return 'replaced';

    // Close the question as soon as nobody who is still in the room is being
    // waited for. Comparing currentAnswers.size against participants.size was
    // wrong in one direction that never healed: a participant leaves
    // `participants` the instant their socket closes (they are detached, see
    // detachParticipant()), but their answer stays in currentAnswers, so after any mid-question disconnect the two counts
    // could not become equal again and the presenter had to end every
    // remaining question by hand. Counting who has *not* answered instead
    // ignores answers from people who have left, which is the intent.
    //
    // The emptiness check stays: a question with nobody in the room must not
    // close itself, or a stray answer -- or a room whose last participant
    // dropped -- would silently advance the quiz behind the presenter's back.
    if (this.participants.size > 0 && this.countAwaitedAnswers() === 0) {
      this.closeQuestion();
    }

    return true;
  }

  /**
   * How many connected participants have yet to answer the current question.
   *
   * Deliberately derived from `participants` rather than from a counter kept
   * alongside it: participants come and go mid-question, and a counter would
   * have to be corrected on every join, leave and answer to stay honest.
   */
  countAwaitedAnswers() {
    let awaited = 0;
    for (const [, participant] of this.participants) {
      if (!this.currentAnswers.has(participant.id)) awaited++;
    }
    return awaited;
  }

  /**
   * A participant's answer to the current question as they gave it, or null
   * if they have not answered.
   *
   * Their page can show this again -- after a reload, while they may still
   * change it, and on the results screen. The same as what is stored, except
   * for multiple-choice and ordering questions: stored are the authored
   * indices (see validateAnswer()), but the participant only knows the
   * positions the options were shown in -- and for an ordering question the
   * authored order is the correct one, never sent.
   *
   * @returns {number|number[]|string|null}
   */
  getShownAnswer(participantId) {
    const submitted = this.currentAnswers.get(participantId);
    const question = this.getCurrentQuestion();
    if (submitted === undefined || !question) return null;
    return shownAnswer(question, this.shownOrderFor(participantId), submitted.answer);
  }

  endQuestion() {
    this.clearQuestionTimer();
    const question = this.quiz.questions[this.currentQuestionIndex];

    if (this.state === 'results') {
      const results = this.scoreQuestion(question);
      results.leaderboard = this.getLeaderboard();
      return results;
    }

    const results = this.scoreQuestion(question);

    // Update participant scores
    for (const [participantId, points] of results.scores) {
      const participant = this.getParticipantById(participantId);
      if (participant) {
        participant.score += points;
        participant.answers.push({
          questionIndex: this.currentQuestionIndex,
          answer: this.currentAnswers.get(participantId)?.answer,
          points,
          timestamp: this.currentAnswers.get(participantId)?.timestamp
        });
      }
      // Apart from the participant, who may be purged before the export is
      // taken; see resultRecords.
      const record = this.resultRecords.get(participantId);
      if (record) {
        record.score += points;
        record.answers.push({
          questionIndex: this.currentQuestionIndex,
          answer: this.currentAnswers.get(participantId)?.answer,
          points
        });
      }
    }

    this.recordQuestionStatistics(question, results);

    // Recalculate leaderboard after score updates
    results.leaderboard = this.getLeaderboard();
    this.state = 'results';
    return results;
  }

  /**
   * Count a short answer as right after all, or take that back -- the
   * presenter's call, while the results of the question are on screen.
   * Matching is only as good as the author's list of accepted answers, and a
   * hall will always find a correct spelling nobody thought of.
   *
   * The presenter decides about an answer, never about a person: every answer
   * in the same normalized form as `answer` is re-scored, exactly the group
   * the results view shows. Only answers the matching rejected can be
   * accepted, and only those accepted here can be taken back, so a stray click
   * can neither fail a right answer nor be undone into one.
   *
   * Refused (null) when the question is not a short-answer question, its
   * results are not what is on screen, or nothing would change; a click that
   * arrives from a window the quiz has already moved past is not an error.
   *
   * @param {number} questionIndex the question whose results the presenter saw
   * @param {string} answer any spelling from the group
   * @param {boolean} accepted false to take an earlier acceptance back
   * @returns {object|null} the re-scored results, like endQuestion()'s
   */
  setAnswerAccepted(questionIndex, answer, accepted) {
    if (this.state !== 'results' || questionIndex !== this.currentQuestionIndex) return null;
    const question = this.getCurrentQuestion();
    if (!question || question.type !== 'short-answer') return null;
    const before = this.scoreQuestion(question).scores;
    if (!this.acceptAnswers(question, this.currentAnswers, answer, accepted)) return null;

    // The difference, rather than a fixed 100: scoreQuestion() stays the one
    // place that says what a right answer is worth.
    const results = this.scoreQuestion(question);
    for (const [participantId, points] of results.scores) {
      const delta = points - (before.get(participantId) || 0);
      if (delta === 0) continue;
      // The record for the export is corrected whether or not its participant
      // is still around.
      const record = this.resultRecords.get(participantId);
      if (record) {
        record.score += delta;
        const recorded = record.answers.find(a => a.questionIndex === this.currentQuestionIndex);
        if (recorded) {
          recorded.points = points;
          if (this.currentAnswers.get(participantId)?.acceptedByPresenter) recorded.acceptedByPresenter = true;
          else delete recorded.acceptedByPresenter;
        }
      }
      // Somebody kicked meanwhile, or gone longer than DETACHED_TTL_MS, has no
      // score left to correct.
      const participant = this.getParticipantById(participantId);
      if (!participant) continue;
      participant.score += delta;
      const entry = participant.answers.find(a => a.questionIndex === this.currentQuestionIndex);
      if (entry) entry.points = points;
    }

    const stat = this.questionStats.find(s => s.questionIndex === this.currentQuestionIndex);
    if (stat) Object.assign(stat, this.shortAnswerStatistics(results, question));

    results.leaderboard = this.getLeaderboard();
    return results;
  }

  /**
   * Mark every answer among `submitted` that has the same normalized form as
   * `answer`; see setAnswerAccepted().
   *
   * @returns {boolean} whether any changed
   */
  acceptAnswers(question, submitted, answer, accepted) {
    if (typeof answer !== 'string' || typeof accepted !== 'boolean') return false;
    // Spellings in the group passed validateAnswer(), whose raw bound this is.
    if (answer.length > RAW_ANSWER_FACTOR * answerLengths(question).maxLength) return false;
    // The form matching compared in: in "exact" mode "*" is not "/*".
    const match = matchOf(question);
    const symbols = ignoreSpacesAroundOf(question);
    const form = normalizeAnswer(answer, match, symbols);
    if (form === '') return false;

    let changed = false;
    for (const record of submitted.values()) {
      if (typeof record.answer !== 'string' || normalizeAnswer(record.answer, match, symbols) !== form) continue;
      if (accepted ? record.correct === true : record.acceptedByPresenter !== true) continue;
      record.correct = accepted;
      if (accepted) record.acceptedByPresenter = true;
      else delete record.acceptedByPresenter;
      changed = true;
    }
    return changed;
  }

  /**
   * Snapshot how a question was answered, for the post-game export.
   *
   * Recorded when the question closes rather than derived from participants at
   * the end, because participants do not stay in the room forever once their
   * socket drops -- a detached participant is purged after DETACHED_TTL_MS:
   * anyone who shuts their laptop before the last question would
   * otherwise silently vanish from the statistics, quietly biasing exactly the
   * numbers the lecturer is trying to read.
   *
   * Deliberately aggregate: counts and distributions, never names. Nothing here
   * identifies a participant, which keeps the per-question part of the export
   * free of personal data. What does name somebody is kept apart: names with
   * final scores, gated on consent (see snapshotNamedResults()), and in a quiz
   * that records all answers, everybody's (see getIndividualResults()).
   *
   * In an exam no question closes for everybody at once: finishExam() records
   * them all at the end, and says which question, whose answers and how many
   * participants it is about.
   */
  recordQuestionStatistics(question, results, {
    questionIndex = this.currentQuestionIndex,
    submitted = this.currentAnswers,
    participantCount = this.participants.size
  } = {}) {
    if (this.questionStats.some(s => s.questionIndex === questionIndex)) {
      return; // endQuestion() can be reached twice; record once.
    }

    const answers = Array.from(submitted.values()).map(a => a.answer);
    const stat = {
      questionIndex,
      type: question.type,
      text: question.text,
      responseCount: answers.length,
      participantCount
    };

    if (question.type === 'multiple-choice') {
      const { options } = question;
      const correct = [...(question.correctIndices || [])].sort((a, b) => a - b);
      stat.options = options.map((option, index) => ({
        index,
        text: option,
        isCorrect: correct.includes(index),
        // How many participants selected this option (multi-select counts once
        // per participant per option).
        count: answers.filter(a => Array.isArray(a) && a.includes(index)).length
      }));
      stat.correctIndices = correct;
      stat.correctCount = Array.from(results.scores.values()).filter(p => p > 0).length;
    } else if (question.type === 'estimation') {
      const values = answers.filter(a => typeof a === 'number' && Number.isFinite(a));
      const sorted = [...values].sort((a, b) => a - b);
      const correctAnswer = Number(question.correctAnswer);
      stat.correctAnswer = Number.isFinite(correctAnswer) ? correctAnswer : null;
      stat.min = sorted.length ? sorted[0] : null;
      stat.max = sorted.length ? sorted[sorted.length - 1] : null;
      stat.mean = sorted.length ? meanOf(sorted) : null;
      stat.median = sorted.length
        ? (sorted.length % 2
          ? sorted[(sorted.length - 1) / 2]
          : midpoint(sorted[sorted.length / 2 - 1], sorted[sorted.length / 2]))
        : null;
      // A rough "did they know it" signal: answers within 10% of the truth.
      stat.withinTenPercent = stat.correctAnswer === null
        ? null
        : values.filter(v => isWithin(v, stat.correctAnswer, 10)).length;
      // With bands of the author's own, how many estimates each one scored:
      // what the points in the export were given for.
      if (Array.isArray(question.bands)) {
        const landed = values.map((v) => estimationBand(v, question.correctAnswer, question.bands));
        stat.bands = question.bands.map((band) => ({
          within: band.within,
          points: band.points,
          count: landed.filter((hit) => hit === band).length
        }));
      }
    } else if (question.type === 'ordering') {
      // In the correct order, with how many answers put each item in its
      // place: the item that is misplaced most is the misconception.
      const { options } = question;
      stat.items = options.map((option, index) => ({
        index,
        text: option,
        placedCorrectly: answers.filter(a => Array.isArray(a) && a[index] === index).length
      }));
      stat.correctCount = Array.from(results.scores.values()).filter(p => p === 100).length;
    } else if (question.type === 'short-answer') {
      stat.acceptedAnswers = Array.isArray(question.acceptedAnswers)
        ? question.acceptedAnswers.filter(a => typeof a === 'string')
        : [];
      Object.assign(stat, this.shortAnswerStatistics(results, question, submitted));
    }

    this.questionStats.push(stat);
  }

  /**
   * The part of a short-answer question's statistics that the presenter can
   * still change once the question has closed; see setAnswerAccepted().
   */
  shortAnswerStatistics(results, question, submitted = this.currentAnswers) {
    // Free text, so it can say anything -- a name included. Grouped and
    // counted like everything else here, never attributed to anybody.
    const { groups, otherCount } = groupAnswers(submitted.values(), {
      // After an exam the lecturer looks through all of them, to accept what
      // should have counted; there are no more than students.
      limit: this.exam ? Infinity : SHORT_ANSWER_GROUPS_IN_EXPORT,
      match: matchOf(question),
      ignoreSpacesAround: ignoreSpacesAroundOf(question)
    });
    return {
      correctCount: Array.from(results.scores.values()).filter(p => p > 0).length,
      answers: groups,
      otherAnswerCount: otherCount
    };
  }

  /**
   * Freeze the names and final scores of the participants who agreed to be
   * named. Called once, when the game ends.
   *
   * A snapshot rather than something derived when the export is requested:
   * a participant who drops after the last question is purged after
   * DETACHED_TTL_MS, and the lecturer may reopen the control view later than
   * that. Consent cannot change once the game has ended, so the snapshot
   * cannot go stale.
   *
   * Name and score only -- exactly what was agreed to. No id, no rank, no
   * answers.
   */
  snapshotNamedResults() {
    if (!this.recordsNamedResults()) return;
    const consenting = new Set();
    for (const [, p] of this.participants) if (p.consent) consenting.add(p.id);
    for (const [id, { participant }] of this.detached) if (participant.consent) consenting.add(id);
    this.namedResults = this.getLeaderboard()
      .filter((entry) => consenting.has(entry.id))
      .map(({ name, score }) => ({ name, score }));
  }

  /**
   * In a quiz that records all answers, once the game has ended: every
   * participant who answered anything or is still around, with their name,
   * final score and each answer they gave. null before the end and in any
   * other quiz.
   *
   * Answers are as scoring saw them: option indices for a multiple-choice
   * question, the number, the text, and for an ordering question the authored
   * item indices in the participant's order (0, 1, 2, ... is the correct one).
   * A question somebody did not answer is simply not among their answers.
   *
   * No snapshot is needed, unlike snapshotNamedResults(): the records do not
   * depend on who is still in the room, and nothing changes them once the game
   * has ended.
   */
  getIndividualResults() {
    if (!this.recordsAllResults() || this.state !== 'ended') return null;
    return Array.from(this.resultRecords.values())
      .map((record) => ({
        name: record.name,
        score: record.score,
        ...(record.removed ? { removed: true } : {}),
        answers: record.answers.map((a) => ({ ...a }))
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Aggregate statistics for every question that has been played, plus -- once
   * the game has ended -- what the quiz records by name: in a room that asks
   * for consent, the names and final scores of those who gave it; in one that
   * records all answers, everybody's. Used by the presenter's post-game export.
   */
  getStatistics() {
    return {
      quizTitle: this.quiz.title,
      roomId: this.roomId,
      sessionName: this.sessionName,
      // Epoch milliseconds; the control window formats it in the lecturer's
      // time zone, which the server does not know.
      playedAt: this.startedAt ?? this.createdAt,
      totalQuestions: this.quiz.questions.length,
      questions: this.questionStats.map(s => ({ ...s })),
      ...(this.exam ? { mode: 'exam', examMinutes: this.exam.minutes + this.exam.extraForAll } : {}),
      recordResults: this.recordMode(),
      recordsNamedResults: this.recordsNamedResults(),
      namedResults: this.namedResults ? this.namedResults.map(r => ({ ...r })) : null,
      individualResults: this.getIndividualResults(),
      // Records the cap evicted; see enforceResultRecordCap().
      droppedIndividualResults: this.droppedResultRecords
    };
  }

  /**
   * How long the open question can still take, in milliseconds: until its
   * time limit closes it. It may close sooner, when everybody has answered or
   * the presenter ends it. Null when no question is open, when it is already
   * closing (see closeQuestion()) or when it has no limit.
   *
   * A duration rather than the start time, so that the pages counting it down,
   * the control window and the students' phones, do not depend on their clocks
   * agreeing with the server's.
   */
  timeRemainingMs() {
    const question = this.getCurrentQuestion();
    if (this.state !== 'question' || this.answerCutoff !== null || !(question?.timeLimit > 0)) return null;
    const elapsed = Date.now() - this.currentQuestionStartTime;
    return Math.max(0, question.timeLimit * 1000 - elapsed);
  }

  // Both the time limit and the grace period run outside the message
  // handler. An uncaught exception here would stop every room on the server.
  scheduleQuestionTimer(delay, callback) {
    this.questionTimer = setTimeout(() => {
      try {
        callback();
      } catch (err) {
        console.error(`auto-ending a question in room ${this.roomId} failed:`, err);
      }
    }, delay);
  }

  clearQuestionTimer() {
    this.answerCutoff = null;
    if (this.questionTimer) {
      clearTimeout(this.questionTimer);
      this.questionTimer = null;
    }
  }

  clearAdvanceTimer() {
    if (this.advanceTimer) {
      clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
    this.advanceAt = null;
  }

  // Time limit, last answer and End Question all take this path. A second
  // trigger must neither restart the grace period nor score a second time.
  closeQuestion() {
    if (this.state !== 'question' || this.answerCutoff !== null) return;
    this.clearQuestionTimer();
    const finish = () => {
      const results = this.endQuestion();
      this.onAutoEnd?.(results);
    };
    if (this.answerGracePeriodMs === 0) {
      finish();
      return;
    }
    this.answerCutoff = Date.now() + this.answerGracePeriodMs;
    this.scheduleQuestionTimer(this.answerGracePeriodMs, finish);
    this.broadcastToParticipants(this.closingMessage());
    // The control window too: until the results come, nothing else would tell
    // the lecturer that End Question has worked.
    this.sendToPresenter(this.closingMessage());
  }

  closingMessage() {
    return { type: 'question_closing', questionIndex: this.currentQuestionIndex };
  }

  /**
   * Score the answers to a question: the current one's, or in an exam those
   * finishExam() collected.
   */
  scoreQuestion(question, submitted = this.currentAnswers) {
    const scores = new Map();
    const rankings = [];
    const ranks = new Map(); // estimation only: participantId -> 1-based place

    if (question.type === 'multiple-choice') {
      /* Guarded like the identical read in getQuestionStatistics. Validation
         makes this unreachable for any quiz that created a room, but scoring is
         reached from a timer, and an unguarded spread on a missing field is
         exactly how this used to become a process exit. */
      const correctSorted = [...(question.correctIndices || [])].sort((a, b) => a - b);
      for (const [participantId, data] of submitted) {
        let points = 0;
        if (Array.isArray(data.answer)) {
          const answerSorted = [...data.answer].sort((a, b) => a - b);
          const isCorrect = answerSorted.length === correctSorted.length &&
            answerSorted.every((val, idx) => val === correctSorted[idx]);
          points = isCorrect ? 100 : 0;
        }
        scores.set(participantId, points);
        rankings.push({ participantId, points, timestamp: data.timestamp });
      }
    } else if (question.type === 'estimation' && this.estimationBandsFor(question)) {
      // Scored by how far off, not ranked; see estimationBandsFor().
      const bands = this.estimationBandsFor(question);
      for (const [participantId, data] of submitted) {
        const band = estimationBand(data.answer, question.correctAnswer, bands);
        const points = band ? band.points : 0;
        scores.set(participantId, points);
        rankings.push({ participantId, points, timestamp: data.timestamp });
      }
    } else if (question.type === 'estimation') {
      // Answers are guaranteed finite by validateAnswer(); the correct answer
      // comes from the quiz file.
      const correct = Number(question.correctAnswer);
      if (!Number.isFinite(correct)) {
        // An author typo that slipped past validation. Nobody is closer than
        // anybody else, and since equally close estimates share a place,
        // everybody would tie for first; nobody scores or is ranked instead.
        for (const [participantId, data] of submitted) {
          scores.set(participantId, 0);
          rankings.push({ participantId, points: 0, timestamp: data.timestamp });
        }
      } else {
        const entries = [];
        for (const [participantId, data] of submitted) {
          entries.push({
            participantId,
            answer: data.answer,
            diff: Math.abs(data.answer - correct),
            // For two distances that are both larger than the largest double,
            // and so both Infinity; see equallyClose().
            halfDiff: Math.abs(data.answer / 2 - correct / 2),
            timestamp: data.timestamp
          });
        }
        // Infinity - Infinity is NaN, which is falsy.
        entries.sort((a, b) => (a.diff - b.diff) || (a.halfDiff - b.halfDiff));

        // Equally close estimates share a place, and the places after them
        // are skipped, as in sport: two tied for first both score 100, the
        // next one 25, and nobody 50. A place, and the points it earns, thus
        // depend only on how many estimates were strictly closer -- a tie
        // never lifts anybody behind it. Submission time plays no part: it
        // measures the network as much as the participant, and nothing else
        // in the game rewards speed.
        let place = 0;
        let placeHolder = null; // the first estimate on the current place
        entries.forEach((entry, index) => {
          // Compared with the first estimate on the place, not the previous
          // one, so that a chain of near-ties cannot drift.
          if (placeHolder === null || !equallyClose(placeHolder.answer, entry.answer, correct)) {
            place = index + 1;
            placeHolder = entry;
          }
          const points = ESTIMATION_POINTS[place - 1] ?? 0;
          scores.set(entry.participantId, points);
          ranks.set(entry.participantId, place);
          rankings.push({ participantId: entry.participantId, points, timestamp: entry.timestamp });
        });
      }
    } else if (question.type === 'short-answer') {
      // Matched as each answer came in; see submitAnswer().
      for (const [participantId, data] of submitted) {
        const points = data.correct === true ? 100 : 0;
        scores.set(participantId, points);
        rankings.push({ participantId, points, timestamp: data.timestamp });
      }
    } else if (question.type === 'ordering') {
      // Answers are in authored indices (see validateAnswer()), and the
      // author lists the items in the correct order: right is 0, 1, 2, ...
      // All or nothing, like a multiple-choice question.
      for (const [participantId, data] of submitted) {
        const points = Array.isArray(data.answer) && isIdentity(data.answer) ? 100 : 0;
        scores.set(participantId, points);
        rankings.push({ participantId, points, timestamp: data.timestamp });
      }
    }

    // Get leaderboard after this question
    const leaderboard = this.getLeaderboard();

    return { scores, rankings, ranks, leaderboard };
  }

  /**
   * How one participant did on the question that just closed, for their own
   * results screen.
   *
   * Deliberately the minimum: the question itself (so it can be shown again),
   * the participant's own answer, and a verdict -- right or wrong, or for an
   * estimate how it ranked among everybody's (in a practice game, which band
   * of relative error it fell into and what that scored). Unless the quiz's
   * author opted in (see getExpectedAnswer()), it never carries the correct
   * answer (revealing it is the presenter's call, on the projector) or the
   * distance to it (which together with one's own answer *is* the correct
   * answer). It never carries anything about another participant beyond a
   * count.
   *
   * @param {string} participantId
   * @param {{scores: Map, ranks: Map}} results scoreQuestion()'s result for the
   *   current question; passed in so a room full of participants is scored
   *   once, not once per participant.
   */
  getAnswerFeedback(participantId, results) {
    const question = this.getCurrentQuestion();
    if (!question) return null;

    const submitted = this.currentAnswers.get(participantId);
    const order = this.shownOrderFor(participantId);
    const feedback = answerFeedback(question, order, submitted, results.scores.get(participantId) || 0);

    const bands = question.type === 'estimation' ? this.estimationBandsFor(question) : null;
    if (bands) {
      const band = submitted ? estimationBand(submitted.answer, question.correctAnswer, bands) : null;
      Object.assign(feedback, bandFeedback(bands, band));
    } else if (question.type === 'estimation') {
      feedback.answerCount = this.currentAnswers.size;
      // Shared by equally close estimates, and absent when the quiz's correct
      // answer is unusable; see scoreQuestion().
      feedback.rank = feedback.answered
        ? results.ranks.get(participantId) ?? null
        : null;
    }

    if (this.showsCorrectAnswers()) {
      const expected = this.getExpectedAnswer(question, participantId);
      if (expected) feedback.expected = expected;
    }

    return feedback;
  }

  /**
   * The correct answer to the current question; see expectedAnswer() in
   * questions.js. Only for a quiz whose author set `showCorrectAnswers`, and
   * only ever sent with the feedback on a question that has closed -- nobody
   * can still answer it.
   *
   * @param {object} question the current question
   * @param {string} participantId whose list of options the correct ones are
   *   positions in, for a multiple-choice question
   * @returns {object|null} null when the question has nothing to show.
   */
  getExpectedAnswer(question, participantId) {
    return expectedAnswer(question, this.shownOrderFor(participantId));
  }

  nextQuestion() {
    if (this.currentQuestionIndex < this.quiz.questions.length - 1) {
      this.currentQuestionIndex++;
      this.startQuestion();
      return true;
    }
    return false;
  }

  /**
   * Everybody's score, including participants who are reconnecting.
   *
   * Including them is deliberate, and the same argument as the one made for
   * recordQuestionStatistics(): otherwise somebody whose phone drops for ten
   * seconds vanishes from the board and every rank below theirs jumps, then
   * jumps back when they return. Nothing here says who is offline -- this list
   * goes to every participant.
   */
  getLeaderboard() {
    const list = [];
    if (this.exam) {
      // Everybody who took part, also those who have left; only the presenter
      // ever sees it, and all scores are 0 until the exam is over.
      for (const [id, { name, score, removed }] of this.resultRecords) {
        if (!removed) list.push({ id, name, score });
      }
      return list.sort((a, b) => b.score - a.score);
    }
    for (const [, p] of this.participants) {
      list.push({ id: p.id, name: p.name, score: p.score });
    }
    for (const [, { participant: p }] of this.detached) {
      list.push({ id: p.id, name: p.name, score: p.score });
    }
    list.sort((a, b) => b.score - a.score);
    return list;
  }

  /**
   * How one participant stands, for a room whose participants do not get the
   * leaderboard (see leaderboardMode()): their own score, and in 'rank-only'
   * their place and how many take part. Nothing in it names anybody else.
   *
   * Equal scores share a place, and the places after them are skipped -- a
   * place depends only on how many scored strictly more, never on the order
   * people joined in.
   *
   * @param {string} participantId
   * @param {Array} [leaderboard] getLeaderboard()'s result, passed in so a
   *   room full of participants is ranked from one list.
   * @returns {{score: number, rank?: number|null, of?: number}}
   */
  getStanding(participantId, leaderboard = this.getLeaderboard()) {
    const own = leaderboard.find((entry) => entry.id === participantId);
    const standing = { score: own ? own.score : 0 };
    if (this.leaderboardMode() === 'rank-only') {
      standing.rank = own ? 1 + leaderboard.filter((entry) => entry.score > own.score).length : null;
      standing.of = leaderboard.length;
    }
    return standing;
  }

  /**
   * A practice game's final tally for its one student. "Correct" means full
   * points: a right multiple-choice or short answer, or an estimate within the
   * closest band.
   */
  getPracticeSummary() {
    const participant = this.participants.values().next().value
      ?? this.detached.values().next().value?.participant;
    const answers = participant ? participant.answers : [];
    return {
      score: participant ? participant.score : 0,
      maxScore: this.quiz.questions.length * 100,
      correct: answers.filter((a) => a.points === 100).length,
      total: this.quiz.questions.length
    };
  }

  getCurrentQuestion() {
    if (this.currentQuestionIndex >= 0 && this.currentQuestionIndex < this.quiz.questions.length) {
      return this.quiz.questions[this.currentQuestionIndex];
    }
    return null;
  }

  /**
   * The current question as participants may see it; see publicQuestion() in
   * questions.js. Drawn once per question for an ordering question (see
   * startQuestion()), and once per participant for a multiple-choice one.
   */
  getPublicQuestion(participantId) {
    const question = this.getCurrentQuestion();
    return question ? publicQuestion(question, this.shownOrderFor(participantId)) : null;
  }

  /**
   * The order a participant sees the options of the current multiple-choice
   * question in, as authored option indices: position i shows option
   * order[i]. Drawn when it is first needed and kept until the next question
   * starts, so that a reload, a rejoin and the results show the same list.
   *
   * The authored order unless the question sets `randomOrder: true`: an
   * author opts in, because an option such as "all of the above" only makes
   * sense where it was put. Also the authored order when nobody in
   * particular asks (`participantId` absent): that is the order the presenter
   * sees.
   *
   * Otherwise random for each participant, so that what is on the
   * neighbour's screen says nothing about one's own -- with crypto's
   * generator, so that the orders one participant sees say nothing about
   * anybody else's either.
   *
   * @param {string} [participantId]
   * @returns {number[]|null} null unless the current question is a
   *   multiple-choice question.
   */
  optionOrderFor(participantId) {
    const question = this.getCurrentQuestion();
    if (question?.type !== 'multiple-choice') return null;
    if (question.randomOrder !== true || participantId === undefined) {
      return question.options.map((_, index) => index);
    }
    let order = this.optionOrders.get(participantId);
    if (!order) {
      order = randomPermutation(question.options.length, randomInt);
      this.optionOrders.set(participantId, order);
    }
    return order;
  }

  broadcast(message, excludeWs = null) {
    const msg = JSON.stringify(message);
    for (const [ws] of this.participants) {
      if (ws !== excludeWs && ws.readyState === 1) {
        ws.send(msg);
      }
    }
    for (const ws of this.presenterWss) {
      if (ws !== excludeWs && ws.readyState === 1) {
        ws.send(msg);
      }
    }
  }

  broadcastToParticipants(message, excludeWs = null) {
    const msg = JSON.stringify(message);
    for (const [ws] of this.participants) {
      if (ws !== excludeWs && ws.readyState === 1) {
        ws.send(msg);
      }
    }
  }

  sendToPresenter(message) {
    const msg = JSON.stringify(message);
    for (const ws of this.presenterWss) {
      if (ws.readyState === 1) {
        ws.send(msg);
      }
    }
  }

  getSummary() {
    return {
      roomId: this.roomId,
      title: this.quiz.title,
      state: this.state,
      participantCount: this.participants.size,
      currentQuestionIndex: this.currentQuestionIndex,
      totalQuestions: this.quiz.questions.length,
      createdAt: this.createdAt
    };
  }
}

/** Global ceiling on concurrent rooms; `create_room` is unauthenticated. */
const MAX_ROOMS = 500;

/**
 * Global ceiling on concurrent practice games, counted apart from MAX_ROOMS so
 * that students practising can never stop a lecture from opening a room. Higher
 * because a practice room is small: its quiz is shared with the catalog.
 */
const MAX_PRACTICE_ROOMS = 2000;

class RoomManager {
  constructor() {
    this.rooms = new Map(); // roomId -> Room
    // presenterToken -> roomId of that presenter's single active room.
    // Deliberately NOT a Set: one active room per presenter is what makes
    // create-or-resume unambiguous, and it means there is no code path
    // anywhere that can enumerate rooms.
    this.activeRoomByToken = new Map();
    // Optional hook: called with the Room after it has been removed, whether by
    // expiry or explicitly. Lets the transport layer release per-client quotas
    // without this module knowing anything about connections.
    this.onRoomRemoved = null;
    // How many of `rooms` are practice games; see openPracticeRoom().
    this.practiceRoomCount = 0;
  }

  /**
   * Open a room for a presenter: resume theirs if one is still running,
   * otherwise create a new one.
   *
   * This is what makes a dropped WebSocket survivable. The presenter page
   * re-sends this on every reconnect, and previously each attempt minted a
   * fresh room with a fresh code -- so a brief network glitch silently
   * stranded every participant who had already joined. Resuming keeps the
   * room code, the scores and the participants intact.
   *
   * A room that has *ended* is not resumed; the next call starts a fresh one.
   *
   * @returns {{room: Room, resumed: boolean}}
   * @throws {Error} when the server is at capacity.
   */
  /**
   * The presenter's resumable room, if they have one.
   *
   * Returns undefined when there is nothing to resume, which is the caller's
   * signal that a genuinely new room is about to be created (and that the quiz
   * therefore needs sanitizing, and quotas checking).
   *
   * @returns {Room|undefined}
   */
  openRoomIfPresent(presenterToken) {
    const existingId = this.activeRoomByToken.get(presenterToken);
    if (existingId === undefined) return undefined;
    const existing = this.rooms.get(existingId);
    if (existing && existing.state !== 'ended') return existing;
    this.activeRoomByToken.delete(presenterToken);
    return undefined;
  }

  openRoom(presenterToken, quiz) {
    const existing = this.openRoomIfPresent(presenterToken);
    if (existing) return { room: existing, resumed: true };

    if (this.rooms.size - this.practiceRoomCount >= MAX_ROOMS) {
      throw new Error('Server is at capacity');
    }

    const roomId = this.generateRoomId();
    const room = new Room(roomId, presenterToken, quiz);
    this.rooms.set(roomId, room);
    this.activeRoomByToken.set(presenterToken, roomId);
    return { room, resumed: false };
  }

  /**
   * Open a practice game: a room for one student, with no presenter.
   *
   * The presenter token is random and never registered in activeRoomByToken,
   * so no `control_connect` can match it and no `create_room` can resume it.
   * `quiz` is the catalog's frozen copy, shared with every other game of it.
   *
   * @returns {Room}
   * @throws {Error} when MAX_PRACTICE_ROOMS games are already running.
   */
  openPracticeRoom(quiz) {
    if (this.practiceRoomCount >= MAX_PRACTICE_ROOMS) {
      throw new Error('Server is at capacity');
    }
    const room = new Room(this.generateRoomId(), randomBytes(32).toString('base64url'), quiz);
    room.practice = true;
    this.rooms.set(room.roomId, room);
    this.practiceRoomCount++;
    return room;
  }

  getRoom(roomId) {
    return this.rooms.get(roomId);
  }

  removeRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.clearQuestionTimer();
    room.clearAdvanceTimer();
    room.clearExamTimers();
    this.rooms.delete(roomId);
    if (room.practice) this.practiceRoomCount--;
    if (this.activeRoomByToken.get(room.presenterToken) === roomId) {
      this.activeRoomByToken.delete(room.presenterToken);
    }
    if (typeof this.onRoomRemoved === 'function') this.onRoomRemoved(room);
  }

  /**
   * Discard expired rooms. Called periodically; returns the ids removed so the
   * caller can log them.
   */
  sweep(now = Date.now()) {
    const removed = [];
    for (const [roomId, room] of this.rooms) {
      if (room.isExpired(now)) {
        removed.push(roomId);
      } else {
        room.sweepDetached(now);
      }
    }
    for (const roomId of removed) this.removeRoom(roomId);
    return removed;
  }

  /**
   * Generate a room id that is not currently in use.
   *
   * Uses `crypto.randomInt` rather than `Math.random()`: the old version could
   * in principle hand out an id that was already taken, which would have
   * silently replaced a running room in the map.
   */
  generateRoomId() {
    // With a 32-character alphabet and 6 positions there are ~10^9 ids, so a
    // clash is already unlikely; the loop makes it impossible rather than
    // improbable. The length grows only in the pathological case.
    for (let length = ROOM_ID_LENGTH; length < ROOM_ID_LENGTH + 4; length++) {
      for (let attempt = 0; attempt < 1000; attempt++) {
        let id = '';
        for (let i = 0; i < length; i++) {
          id += ROOM_ID_ALPHABET[randomInt(0, ROOM_ID_ALPHABET.length)];
        }
        if (!this.rooms.has(id)) return id;
      }
    }
    throw new Error('Unable to allocate a room id');
  }

  hashPassword(password) {
    return createHash('sha256').update(password).digest('hex');
  }
}

export {
  Room,
  RoomManager,
  ROOM_ID_ALPHABET,
  EMPTY_ROOM_TTL_MS,
  ENDED_ROOM_TTL_MS,
  ABSOLUTE_ROOM_TTL_MS,
  DETACHED_TTL_MS,
  DETACHED_CAP_MIN,
  MAX_ROOMS,
  MAX_PRACTICE_ROOMS,
  PRACTICE_ESTIMATION_BANDS,
  estimationBand
};
