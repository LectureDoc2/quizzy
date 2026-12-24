/**
 * Property-based tests: the entry points a student reaches, fed with values
 * fast-check makes up, and checked against what must hold for every one of
 * them. Where extreme-values.test.js tries the edges somebody thought of, this
 * looks for the ones nobody did.
 *
 *   FUZZ_RUNS=20000 node --test test/fuzz.test.js   a longer search
 *   FUZZ_SEED=1234 node --test test/fuzz.test.js     replay a failure
 *
 * A failure prints its seed, the path to it and the smallest input that still
 * fails. Pass the seed back as FUZZ_SEED to see the same run again.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as fc from 'fast-check';
import { Room, RoomManager, estimationBand } from '../src/rooms.js';
import { validateName, nameLength, NAME_PATTERN, NAME_MIN_LENGTH, NAME_MAX_LENGTH } from '../src/name-validator.js';
import { checkName } from '@quizzy/core/name-rules.js';
import {
  answerLengths, measuredLength, matchesAcceptedAnswer, groupAnswers, normalizeAnswer, MATCH_MODES
} from '@quizzy/core/short-answer.js';
import { nonFiniteNumbers } from './extreme-values.js';
import './fuzz-settings.js';

const ws = () => ({ readyState: 1, send() {} });

/* ------------------------------------------------------------ generators */

/** Any double, the extremes included, and not only the ones near zero. */
const finite = fc.double({ noNaN: true, noDefaultInfinity: true });
const nonZeroFinite = finite.filter((x) => x !== 0);

/** Any JSON value, and the values JSON cannot carry. */
const anyValue = fc.oneof(
  fc.jsonValue(),
  fc.anything(),
  fc.constantFrom(NaN, Infinity, -Infinity, -0, undefined),
  fc.array(fc.oneof(fc.integer({ min: -2, max: 8 }), finite, fc.constantFrom(NaN, -0)), { maxLength: 12 })
);

/** Text with everything in it: control characters, lone surrogates, combining marks. */
const anyText = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 80 }),
  fc.string({ unit: 'grapheme-composite', maxLength: 40 }),
  fc.string({ unit: fc.constantFrom(' ', '\t', 'a', 'Z', '-', "'", '\u00E9', 'e', '\u0301', '\u00A0', '\u200B'), maxLength: 60 })
);

/** Bands as the validator accepts them: `within` rising, `points` never, 100 in the first. */
const validBands = fc.array(
  // `within`: 0.001 to 1000, with at most three decimals.
  fc.record({ within: fc.integer({ min: 1, max: 1_000_000 }).map((n) => n / 1000), points: fc.integer({ min: 0, max: 100 }) }),
  { minLength: 1, maxLength: 5 }
).map((bands) => {
  const withins = [...new Set(bands.map((b) => b.within))].sort((a, b) => a - b);
  const points = bands.map((b) => b.points).sort((a, b) => b - a);
  return withins.map((within, i) => ({ within, points: i === 0 ? 100 : points[i] }));
});

/** An estimate near `correct`, so that the band edges are hit, or anywhere at all. */
const estimateFor = (correct) => fc.oneof(
  finite,
  fc.double({ min: -3, max: 3, noNaN: true }).map((f) => correct * (1 + f)).filter(Number.isFinite)
);

/* ----------------------------------------------- exact arithmetic, for reference */

/**
 * A finite double as an exact integer, scaled by 2^1074 so that even the
 * smallest double is a whole number. Differences and products of these are
 * exact, which no floating-point check can be.
 */
function exact(x) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  const exponent = Number((bits >> 52n) & 0x7FFn);
  const fraction = bits & ((1n << 52n) - 1n);
  const mantissa = exponent === 0 ? fraction : fraction | (1n << 52n);
  const value = mantissa << BigInt(Math.max(exponent, 1) - 1);
  return bits >> 63n ? -value : value;
}

const abs = (n) => (n < 0n ? -n : n);

/** Whether `answer` is at most `within` percent off `correct`, exactly. */
function exactlyWithin(answer, correct, within) {
  const scale = 1n << 1074n;
  return abs(exact(answer) - exact(correct)) * 100n * scale <= abs(exact(correct)) * exact(within);
}

/* ---------------------------------------------------------------- answers */

const QUESTIONS = {
  estimation: { type: 'estimation', text: 'How many?', correctAnswer: 200 },
  banded: { type: 'estimation', text: 'How many?', correctAnswer: 200, bands: [{ within: 10, points: 100 }] },
  'multiple-choice': { type: 'multiple-choice', text: 'Which?', options: ['a', 'b', 'c', 'd'], correctIndices: [1], randomOrder: true },
  'short-answer': { type: 'short-answer', text: 'Name it', acceptedAnswers: ['Ada [Augusta] Lovelace', 'Gr\u00E4fin'] },
  ordering: { type: 'ordering', text: 'Sort', options: ['1', '2', '3', '4'] }
};

function openRoom(question, { count = 1, practice = false } = {}) {
  const quiz = { title: 'T', questions: [question] };
  const room = practice ? new RoomManager().openPracticeRoom(quiz) : new Room('ABC123', 'token', quiz);
  const participants = Array.from({ length: count }, (_, i) => room.addParticipant(ws(), `Student ${i}`));
  room.startGame();
  return { room, participants };
}

describe('Fuzzing: any answer to any question', () => {
  for (const [type, question] of Object.entries(QUESTIONS)) {
    it(`a ${type} question refuses what it cannot use, and scores what it accepts`, async () => {
      await fc.assert(fc.property(fc.array(anyValue, { minLength: 1, maxLength: 4 }), (answers) => {
        const { room, participants } = openRoom(question, { count: answers.length + 1 });
        answers.forEach((answer, i) => {
          const result = room.validateAnswer(answer, participants[i].id);
          if (!result.valid) {
            assert.strictEqual(room.submitAnswer(participants[i].id, answer), false);
            return;
          }
          if (question.type === 'estimation') assert.ok(Number.isFinite(result.answer));
          if (question.type === 'multiple-choice') {
            assert.ok(result.answer.every((i, k, all) => Number.isInteger(i) && i >= 0 && i < 4 && (k === 0 || all[k - 1] < i)),
              'distinct option indices, in order');
          }
          if (question.type === 'ordering') assert.deepStrictEqual([...result.answer].sort(), [0, 1, 2, 3]);
          if (question.type === 'short-answer') assert.strictEqual(typeof result.answer, 'string');
          assert.ok(room.submitAnswer(participants[i].id, answer));
        });
        const results = room.endQuestion();
        for (const p of participants) room.getAnswerFeedback(p.id, results);
        assert.deepStrictEqual(nonFiniteNumbers({ scores: results.scores, statistics: room.getStatistics() }), []);
      }));
    });
  }
});

describe('Fuzzing: estimates', () => {
  it('lands in a band exactly when the exact arithmetic says so', async () => {
    await fc.assert(fc.property(nonZeroFinite.chain((correct) => fc.tuple(fc.constant(correct), estimateFor(correct))),
      fc.double({ min: 1e-6, max: 1000, noNaN: true }),
      ([correct, answer], within) => {
        const band = estimationBand(answer, correct, [{ within, points: 1 }]);
        // Inside by a margin: must be in. Outside by a margin: must be out. The
        // band's own tolerance (1e-9) lies between the two.
        if (exactlyWithin(answer, correct, within * (1 - 1e-12))) assert.notStrictEqual(band, null, 'inside');
        if (!exactlyWithin(answer, correct, within * (1 + 1e-8))) assert.strictEqual(band, null, 'outside');
      }));
  });

  it('never scores a closer estimate lower, with any bands', async () => {
    await fc.assert(fc.property(nonZeroFinite, validBands, finite, finite, (correct, bands, a, b) => {
      const [closer, farther] = abs(exact(a) - exact(correct)) <= abs(exact(b) - exact(correct)) ? [a, b] : [b, a];
      const points = (x) => estimationBand(x, correct, bands)?.points ?? 0;
      assert.ok(points(closer) >= points(farther), `${closer} scored less than ${farther} on ${correct}`);
      assert.ok(bands.some((band) => band.points === points(farther)) || points(farther) === 0);
    }));
  });

  it('ranks by distance: a closer estimate never gets a worse place, an equally close one the same', async () => {
    await fc.assert(fc.property(finite, fc.array(finite, { minLength: 2, maxLength: 8 }), (correct, answers) => {
      const { room, participants } = openRoom({ ...QUESTIONS.estimation, correctAnswer: correct }, { count: answers.length + 1 });
      answers.forEach((answer, i) => room.submitAnswer(participants[i].id, answer));
      const { ranks, scores } = room.scoreQuestion(room.getCurrentQuestion());
      const distance = answers.map((x) => abs(exact(x) - exact(correct)));
      answers.forEach((_, i) => answers.forEach((__, j) => {
        const [ri, rj] = [ranks.get(participants[i].id), ranks.get(participants[j].id)];
        if (distance[i] < distance[j]) assert.ok(ri <= rj, `${answers[i]} closer to ${correct} than ${answers[j]}`);
        if (distance[i] === distance[j]) assert.strictEqual(ri, rj, `${answers[i]} as close to ${correct} as ${answers[j]}`);
      }));
      for (const points of scores.values()) assert.ok([0, 25, 50, 100].includes(points));
    }));
  });

  it('keeps mean and median finite and between the smallest and largest estimate', async () => {
    await fc.assert(fc.property(finite, fc.array(finite, { minLength: 1, maxLength: 9 }), (correct, answers) => {
      const { room, participants } = openRoom({ ...QUESTIONS.estimation, correctAnswer: correct }, { count: answers.length });
      answers.forEach((answer, i) => room.submitAnswer(participants[i].id, answer));
      if (room.state === 'question') room.endQuestion();
      const { mean, median, min, max, withinTenPercent } = room.questionStats[0];
      for (const value of [mean, median]) assert.ok(Number.isFinite(value) && value >= min && value <= max, `${value} in [${min}, ${max}]`);
      assert.ok(Number.isInteger(withinTenPercent) && withinTenPercent <= answers.length);
    }));
  });

  it('averages integers exactly, however they cancel', async () => {
    // Whole numbers, so that BigInt adds them up exactly; Number() rounds the
    // sum once, as the mean must.
    const whole = fc.double({ min: -(2 ** 80), max: 2 ** 80, noNaN: true }).map(Math.trunc);
    await fc.assert(fc.property(fc.array(whole, { minLength: 1, maxLength: 9 }), (answers) => {
      const { room, participants } = openRoom({ ...QUESTIONS.estimation, correctAnswer: 1 }, { count: answers.length });
      answers.forEach((answer, i) => room.submitAnswer(participants[i].id, answer));
      if (room.state === 'question') room.endQuestion();
      const { mean, min, max } = room.questionStats[0];
      const exact = Number(answers.reduce((sum, v) => sum + BigInt(v), 0n)) / answers.length;
      assert.strictEqual(mean, Math.min(max, Math.max(min, exact)));
    }));
  });

  it('scores a practice game\'s estimates by bands, and counts the first band as right', async () => {
    await fc.assert(fc.property(nonZeroFinite, validBands, finite, (correct, bands, answer) => {
      const { room, participants: [student] } = openRoom({ ...QUESTIONS.banded, correctAnswer: correct, bands }, { practice: true });
      room.submitAnswer(student.id, answer);
      if (room.state === 'question') room.endQuestion();
      const summary = room.getPracticeSummary();
      const band = estimationBand(answer, correct, bands);
      assert.strictEqual(summary.score, band ? band.points : 0);
      assert.strictEqual(summary.maxScore, 100);
      // Right: full points, which the first band always gives.
      assert.strictEqual(summary.correct, band?.points === 100 ? 1 : 0);
    }));
  });
});

describe('Fuzzing: short answers', () => {
  const question = QUESTIONS['short-answer'];
  const { maxLength } = answerLengths(question);

  it('accepts what the page lets through, and only well-formed text', async () => {
    await fc.assert(fc.property(anyText, (text) => {
      const { room, participants: [p] } = openRoom(question, { count: 2 });
      const result = room.validateAnswer(text, p.id);
      const collapsed = text.replace(/\s+/g, ' ').trim();
      // The page's check: not blank, no longer than the limit as measured.
      const pageAllows = collapsed !== '' && !/\p{Cc}/u.test(collapsed) &&
        measuredLength(text) <= maxLength && text.length <= 2 * maxLength;
      if (pageAllows) assert.ok(result.valid, `the page lets ${JSON.stringify(text)} through`);
      if (result.valid) {
        assert.strictEqual(result.answer, collapsed);
        assert.ok(measuredLength(result.answer) <= maxLength);
        assert.deepStrictEqual(room.validateAnswer(result.answer, p.id), result, 'validating again changes nothing');
      }
      assert.strictEqual(typeof matchesAcceptedAnswer(question, text), 'boolean');
    }));
  });

  it('normalizes the same way twice, and groups answers by their normal form', async () => {
    await fc.assert(fc.property(fc.array(anyText, { maxLength: 6 }), fc.constantFrom(...MATCH_MODES), (texts, match) => {
      for (const text of texts) {
        const once = normalizeAnswer(text, match);
        assert.strictEqual(normalizeAnswer(once, match), once);
      }
      const { groups, otherCount } = groupAnswers(texts.map((answer) => ({ answer })), { match, limit: 3 });
      assert.strictEqual(groups.reduce((sum, g) => sum + g.count, otherCount), texts.length);
    }));
  });
});

describe('Fuzzing: names', () => {
  it('accepts only trimmed, composed names of the right length, and the page agrees', async () => {
    await fc.assert(fc.property(fc.oneof(anyText, anyValue), (name) => {
      const result = validateName(name);
      const page = checkName(name);
      if (result.code !== 'name_not_allowed') assert.strictEqual(page.valid, result.valid, 'the page and the server agree');
      if (!result.valid) return;
      assert.strictEqual(result.name, result.name.trim().normalize('NFC'));
      assert.ok(nameLength(result.name) >= NAME_MIN_LENGTH && nameLength(result.name) <= NAME_MAX_LENGTH);
      assert.ok(NAME_PATTERN.test(result.name));
      assert.deepStrictEqual(validateName(result.name), result, 'checking an accepted name again changes nothing');
    }));
  });
});

describe('Fuzzing: a whole game played by a hostile room', () => {
  const step = fc.oneof(
    fc.record({ op: fc.constant('answer'), who: fc.nat(4), answer: anyValue }),
    fc.record({ op: fc.constant('consent'), who: fc.nat(4), consent: anyValue }),
    fc.record({ op: fc.constant('leave'), who: fc.nat(4) }),
    fc.record({ op: fc.constant('return'), who: fc.nat(4), token: fc.oneof(anyValue, fc.constant('real')) }),
    fc.record({ op: fc.constantFrom('end', 'next') })
  );

  it('never throws, never stores an unusable answer, and keeps every number finite', async () => {
    const questions = Object.values(QUESTIONS);
    await fc.assert(fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
      const room = new Room('ABC123', 'token', { title: 'T', recordResults: 'named', questions });
      const sockets = Array.from({ length: 5 }, ws);
      const people = sockets.map((socket, i) => room.addParticipant(socket, `Student ${i}`));
      const tokens = people.map((p) => room.resumeTokenFor(p.id));
      room.startGame();
      for (const s of steps) {
        const p = people[s.who];
        if (s.op === 'answer') room.submitAnswer(p?.id, s.answer);
        if (s.op === 'consent' && room.setConsent(p.id, s.consent)) assert.strictEqual(typeof s.consent, 'boolean');
        if (s.op === 'leave') room.detachParticipant(sockets[s.who]);
        if (s.op === 'return') {
          const socket = ws();
          if (room.reattachParticipant(s.token === 'real' ? tokens[s.who] : s.token, socket)) sockets[s.who] = socket;
        }
        if (s.op === 'end' && room.state === 'question') room.endQuestion();
        if (s.op === 'next' && room.state === 'results' && !room.nextQuestion()) break;
        for (const [id, record] of room.currentAnswers) {
          assert.ok(people.some((person) => person.id === id), 'an answer belongs to somebody in the room');
          assert.notStrictEqual(record.answer, undefined);
        }
      }
      assert.deepStrictEqual(nonFiniteNumbers({
        leaderboard: room.getLeaderboard(), statistics: room.getStatistics(), people: people.map((p) => p.score)
      }), []);
    }));
  });
});

describe('Fuzzing: a whole exam taken by a hostile room', () => {
  const real = fc.constant('real');
  const step = fc.oneof(
    fc.record({ op: fc.constantFrom('save', 'advance'), who: fc.nat(4), position: fc.oneof(real, real, real, anyValue), answer: anyValue }),
    fc.record({ op: fc.constantFrom('end', 'leave', 'lose', 'return'), who: fc.nat(4) }),
    fc.record({ op: fc.constant('extra'), who: fc.option(fc.nat(4)), minutes: fc.oneof(fc.integer({ min: -5, max: 700 }), anyValue) }),
    fc.record({ op: fc.constant('wait'), minutes: fc.integer({ min: 0, max: 8 }) })
  );

  it('never throws, never goes back, never changes a final answer, and tells no result before the end', async () => {
    const questions = Object.values(QUESTIONS).map((question) =>
      question.type === 'estimation' ? { ...question, bands: [{ within: 10, points: 100 }] } : question);
    await fc.assert(fc.property(fc.array(step, { maxLength: 60 }), (steps) => {
      const room = new Room('ABC123', 'token', { title: 'T', mode: 'exam', examMinutes: 20, showCorrectAnswers: true, questions });
      const sockets = Array.from({ length: 5 }, ws);
      const people = sockets.map((socket, i) => room.addParticipant(socket, `Student ${i}`));
      const tokens = people.map((p) => room.resumeTokenFor(p.id));
      let now = Date.now();
      room.startExam(now);
      const { exam } = room;
      const lanes = people.map((p) => exam.lanes.get(p.id));
      // What is final: the answers before the open question, or all of them.
      const final = (lane) => JSON.stringify(lane.order
        .slice(0, lane.endedBy ? undefined : lane.position)
        .map((index) => String(lane.answers.get(index)?.answer ?? null)));
      const seen = lanes.map((lane) => ({ position: 0, endedBy: null, final: final(lane) }));

      for (const s of steps) {
        const id = people[s.who]?.id;
        const lane = lanes[s.who];
        const position = s.position === 'real' ? lane?.position : s.position;
        if (s.op === 'save') exam.save(id, position, s.answer, now);
        if (s.op === 'advance') exam.advance(id, position, s.answer, now);
        if (s.op === 'end') exam.end(id, 'student');
        if (s.op === 'leave') room.leaveExam(id);
        if (s.op === 'lose') room.detachParticipant(sockets[s.who]);
        if (s.op === 'return') {
          const socket = ws();
          const back = room.reattachParticipant(tokens[s.who], socket);
          assert.strictEqual(back === null, lane.left, 'everybody but those who left can come back');
          if (back) sockets[s.who] = socket;
        }
        if (s.op === 'extra') exam.setExtraMinutes(s.who === null ? null : id, s.minutes, now);
        if (s.op === 'wait') now += s.minutes * 60_000;
        exam.closeExpired(now);

        lanes.forEach((l, i) => {
          const before = seen[i];
          assert.ok(l.position >= before.position, 'nobody goes back');
          if (before.endedBy) {
            assert.strictEqual(l.endedBy, before.endedBy, 'an exam that ended stays ended');
            assert.strictEqual(final(l), before.final, 'and its answers stay what they were');
          } else {
            const kept = JSON.parse(before.final);
            assert.deepStrictEqual(JSON.parse(final(l)).slice(0, before.position), kept, 'answers behind are final');
          }
          seen[i] = { position: l.position, endedBy: l.endedBy, final: final(l) };
          assert.strictEqual(room.getExamResult(people[i].id), null, 'no result while the exam runs');
        });
        assert.ok([...room.resultRecords.values()].every((r) => r.score === 0 && r.answers.length === 0));
        assert.strictEqual(exam.isOver(now), lanes.every((l) => l.endedBy));
      }

      room.finishExam(now);
      assert.deepStrictEqual(nonFiniteNumbers({
        results: people.map((p) => room.getExamResult(p.id)), statistics: room.getStatistics()
      }), []);
    }));
  });
});
