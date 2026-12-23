/**
 * Every field a student controls, tried with the values at the edges: NaN,
 * ±0, ±Infinity, the largest and smallest doubles, empty and huge strings,
 * lone surrogates, decomposed Unicode, the wrong JSON type. See
 * extreme-values.js for the lists, and fuzz.test.js for the same entry points
 * under random input.
 *
 * Two kinds of check: the value is refused or accepted as the field's rules
 * say, and an accepted value cannot make anything downstream -- scoring,
 * feedback, statistics, the export -- throw or carry a number that JSON would
 * turn into null.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Room, RoomManager, PRACTICE_ESTIMATION_BANDS, estimationBand } from '../src/rooms.js';
import { validateName, nameLength, NAME_PATTERN, NAME_MIN_LENGTH, NAME_MAX_LENGTH } from '../src/name-validator.js';
import { PracticeCatalog } from '../src/practice-catalog.js';
import { answerLengths, measuredLength, matchesAcceptedAnswer, groupAnswers } from '@quizzy/core/short-answer.js';
import {
  EXTREME_NUMBERS, FINITE_EXTREME_NUMBERS, EXTREME_STRINGS, EXTREME_JSON, nonFiniteNumbers, label
} from './extreme-values.js';

const ws = () => ({ readyState: 1, send() {} });

const BANDS = [{ within: 5, points: 100 }, { within: 50, points: 40 }, { within: 1000, points: 10 }];

const QUESTIONS = {
  estimation: { type: 'estimation', text: 'How many?', correctAnswer: 200 },
  banded: { type: 'estimation', text: 'How many?', correctAnswer: 200, bands: BANDS },
  'multiple-choice': { type: 'multiple-choice', text: 'Which?', options: ['a', 'b', 'c'], correctIndices: [0, 2] },
  'short-answer': { type: 'short-answer', text: 'Name it', acceptedAnswers: ['Ada Lovelace'] },
  ordering: { type: 'ordering', text: 'Sort', options: ['1', '2', '3'] }
};

/**
 * A room on its first question with `count` participants: live, or a
 * practice game (one student, scored by bands).
 */
function openRoom(question, { count = 1, practice = false, quiz = {} } = {}) {
  const fullQuiz = { title: 'T', questions: [question], ...quiz };
  const room = practice ? new RoomManager().openPracticeRoom(fullQuiz) : new Room('ABC123', 'token', fullQuiz);
  const participants = Array.from({ length: count }, (_, i) =>
    room.addParticipant(ws(), practice ? 'Practice' : `Student ${'abcdefghij'[i % 10]}${'abcdefghij'[Math.floor(i / 10)]}`));
  room.startGame();
  return { room, participants };
}

/** Everything a closed question hands on, none of which may carry a number JSON drops. */
function assertEverythingFinite(room, participants, results, what) {
  const handedOn = {
    scores: [...results.scores.values()],
    feedback: participants.map((p) => room.getAnswerFeedback(p.id, results)),
    leaderboard: room.getLeaderboard(),
    statistics: room.getStatistics(),
    summary: room.practice ? room.getPracticeSummary() : null
  };
  assert.deepStrictEqual(nonFiniteNumbers(handedOn), [], `${what}: everything handed on is finite`);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(handedOn)), `${what}: everything handed on is JSON`);
}

describe('Extreme estimates', () => {
  for (const value of EXTREME_NUMBERS) {
    it(`${Number.isFinite(value) ? 'accepts' : 'refuses'} ${label(value)}`, () => {
      const { room, participants: [p] } = openRoom(QUESTIONS.estimation);
      assert.strictEqual(room.validateAnswer(value, p.id).valid, Number.isFinite(value));
      assert.strictEqual(room.submitAnswer(p.id, value), Number.isFinite(value));
    });
  }

  for (const value of EXTREME_JSON.filter((v) => typeof v !== 'number')) {
    it(`refuses ${label(value)}, which is no number`, () => {
      const { room, participants: [p] } = openRoom(QUESTIONS.estimation);
      assert.deepStrictEqual(room.validateAnswer(value, p.id),
        { valid: false, code: 'invalid_answer', error: 'Answer must be a finite number' });
    });
  }

  const ROOMS = {
    'a live, ranked': { question: QUESTIONS.estimation, practice: false, points: [0, 25, 50, 100] },
    'a live, banded': { question: QUESTIONS.banded, practice: false, points: [0, 10, 40, 100] },
    'a practice': { question: QUESTIONS.estimation, practice: true, points: [0, 25, 50, 100] },
    'a banded practice': { question: QUESTIONS.banded, practice: true, points: [0, 10, 40, 100] }
  };
  const CORRECT_ANSWERS = [200, -200, 1e-300, Number.MIN_VALUE, 1e308, -Number.MAX_VALUE, Number.MAX_SAFE_INTEGER];

  for (const [kind, { question, practice, points }] of Object.entries(ROOMS)) {
    for (const correctAnswer of CORRECT_ANSWERS) {
      it(`scores every extreme estimate in ${kind} game on ${label(correctAnswer)} with finite, allowed points`, () => {
        for (const value of FINITE_EXTREME_NUMBERS) {
          const others = practice ? [] : FINITE_EXTREME_NUMBERS;
          const { room, participants } = openRoom({ ...question, correctAnswer }, { count: 1 + others.length, practice });
          // Everybody answers before the question closes itself.
          [value, ...others].forEach((answer, i) => room.submitAnswer(participants[i].id, answer));
          const results = room.state === 'results' ? room.scoreQuestion(room.getCurrentQuestion()) : room.endQuestion();
          for (const score of results.scores.values()) {
            assert.ok(points.includes(score), `${label(value)} on ${label(correctAnswer)}: ${score} is not one of ${points}`);
          }
          assertEverythingFinite(room, participants, results, `${label(value)} on ${label(correctAnswer)}`);
        }
      });
    }
  }

  describe('band edges where a subtraction overflows', () => {
    const WIDE = [{ within: 200, points: 100 }];

    it('does not put an estimate 270 % off into a 200 % band (Copilot, PR #15)', () => {
      assert.strictEqual(estimationBand(-1.7e308, 1e308, WIDE), null);
    });

    it('still puts an estimate inside a band whose limit overflows into it', () => {
      // 1000 % of 1e308 is far beyond the largest double; any finite
      // estimate of the same sign is within it.
      assert.strictEqual(estimationBand(Number.MAX_VALUE, 1e308, [{ within: 1000, points: 1 }])?.points, 1);
      assert.strictEqual(estimationBand(-Number.MAX_VALUE, -1e308, [{ within: 1000, points: 1 }])?.points, 1);
      assert.strictEqual(estimationBand(-Number.MAX_VALUE, Number.MAX_VALUE, WIDE)?.points, 100, '200 % off is within 200 %');
    });

    it('finds the band of the tiniest numbers, where a difference underflows', () => {
      assert.strictEqual(estimationBand(Number.MIN_VALUE, Number.MIN_VALUE, BANDS), BANDS[0]);
      assert.strictEqual(estimationBand(2 * Number.MIN_VALUE, Number.MIN_VALUE, BANDS), BANDS[2], '100 % off');
      assert.strictEqual(estimationBand(0, Number.MIN_VALUE, [{ within: 99, points: 1 }]), null);
      assert.strictEqual(estimationBand(1e-300, 1.04e-300, BANDS), BANDS[0]);
    });

    it('keeps an estimate exactly at a band\'s edge inside it', () => {
      assert.strictEqual(estimationBand(92.4, 84, PRACTICE_ESTIMATION_BANDS), PRACTICE_ESTIMATION_BANDS[0]);
      assert.strictEqual(estimationBand(1.1e308, 1e308, PRACTICE_ESTIMATION_BANDS), PRACTICE_ESTIMATION_BANDS[0]);
      assert.strictEqual(estimationBand(-0, 0, BANDS), BANDS[0], '-0 is exactly 0');
    });

    it('counts the overflowing estimates in the band statistics as they were scored', () => {
      const { room, participants } = openRoom({ ...QUESTIONS.banded, correctAnswer: 1e308, bands: WIDE }, { count: 2 });
      room.submitAnswer(participants[0].id, -1.7e308);
      room.submitAnswer(participants[1].id, Number.MAX_VALUE);
      if (room.state === 'question') room.endQuestion();
      assert.deepStrictEqual(room.questionStats[0].bands, [{ within: 200, points: 100, count: 1 }]);
      assert.deepStrictEqual(participants.map((p) => p.score), [0, 100]);
    });
  });

  describe('ranking estimates whose distance overflows', () => {
    it('ranks the closer of two estimates first when both are further off than the largest double', () => {
      const { room, participants: [far, farther, close] } = openRoom({ ...QUESTIONS.estimation, correctAnswer: -1e308 }, { count: 3 });
      room.submitAnswer(farther.id, Number.MAX_VALUE);
      room.submitAnswer(far.id, 1e308);
      room.submitAnswer(close.id, -1e308);
      const results = room.scoreQuestion(room.getCurrentQuestion());
      assert.deepStrictEqual([close, far, farther].map((p) => results.ranks.get(p.id)), [1, 2, 3]);
    });

    it('lets two equal estimates share a place when both are further off than the largest double', () => {
      const { room, participants: [one, two, other] } = openRoom({ ...QUESTIONS.estimation, correctAnswer: -1e308 }, { count: 3 });
      room.submitAnswer(one.id, Number.MAX_VALUE);
      room.submitAnswer(two.id, Number.MAX_VALUE);
      room.submitAnswer(other.id, 1);
      const results = room.scoreQuestion(room.getCurrentQuestion());
      assert.deepStrictEqual([other, one, two].map((p) => results.ranks.get(p.id)), [1, 2, 2]);
    });

    it('lets two estimates equally far off on either side share a place', () => {
      const { room, participants: [above, below, other] } = openRoom({ ...QUESTIONS.estimation, correctAnswer: 0 }, { count: 3 });
      room.submitAnswer(above.id, Number.MAX_VALUE);
      room.submitAnswer(below.id, -Number.MAX_VALUE);
      room.submitAnswer(other.id, 1);
      const results = room.scoreQuestion(room.getCurrentQuestion());
      assert.deepStrictEqual([other, above, below].map((p) => results.ranks.get(p.id)), [1, 2, 2]);
    });

    it('does not tie the tiniest estimate with the exact one', () => {
      const { room, participants: [exact, tiny, huge] } = openRoom({ ...QUESTIONS.estimation, correctAnswer: 0 }, { count: 3 });
      room.submitAnswer(exact.id, 0);
      room.submitAnswer(tiny.id, Number.MIN_VALUE);
      room.submitAnswer(huge.id, -Number.MAX_VALUE);
      const results = room.scoreQuestion(room.getCurrentQuestion());
      assert.deepStrictEqual([exact, tiny, huge].map((p) => results.ranks.get(p.id)), [1, 2, 3]);
    });

    it('ties -0 with 0', () => {
      const { room, participants: [plus, minus] } = openRoom({ ...QUESTIONS.estimation, correctAnswer: 5 }, { count: 2 });
      room.submitAnswer(plus.id, 0);
      room.submitAnswer(minus.id, -0);
      const results = room.scoreQuestion(room.getCurrentQuestion());
      assert.deepStrictEqual([plus, minus].map((p) => results.ranks.get(p.id)), [1, 1]);
    });
  });

  describe('statistics of extreme estimates', () => {
    function statsOf(answers, correctAnswer = 1) {
      const { room, participants } = openRoom({ ...QUESTIONS.estimation, correctAnswer }, { count: answers.length });
      answers.forEach((answer, i) => room.submitAnswer(participants[i].id, answer));
      if (room.state === 'question') room.endQuestion();
      return room.questionStats[0];
    }

    it('averages the largest doubles without overflowing', () => {
      const stats = statsOf([Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE]);
      assert.strictEqual(stats.mean, Number.MAX_VALUE);
      assert.strictEqual(stats.median, Number.MAX_VALUE);
      assert.strictEqual(statsOf([1e308, 1e308]).mean, 1e308);
      assert.strictEqual(statsOf([-1e308, -1e308]).median, -1e308);
    });

    it('averages opposite extremes to zero', () => {
      const stats = statsOf([Number.MAX_VALUE, -Number.MAX_VALUE]);
      assert.strictEqual(stats.mean, 0);
      assert.strictEqual(stats.median, 0);
    });

    it('keeps the mean between the smallest and the largest estimate', () => {
      const stats = statsOf([0.1, 0.1, 0.1]);
      assert.strictEqual(stats.mean, 0.1);
      assert.strictEqual(statsOf([Number.MIN_VALUE, Number.MIN_VALUE]).median, Number.MIN_VALUE);
    });

    it('adds up exactly, so that small estimates survive large ones that cancel', () => {
      // Added up in turn, 2 ** 54 - 2 ** 54 swallows the three ones: 0, not 0.6.
      assert.strictEqual(statsOf([2 ** 54, -(2 ** 54), 1, 1, 1]).mean, 0.6);
      assert.strictEqual(statsOf([1e308, 1, -1e308, 1]).mean, 0.5);
      // Exactly halfway between 1 and the next double, and a little more: that
      // little decides which way the sum rounds.
      assert.strictEqual(statsOf([1, 2 ** -53, 2 ** -106]).mean, (1 + 2 ** -52) / 3);
      assert.strictEqual(statsOf([1, 2 ** -53, -(2 ** -106)]).mean, 1 / 3);
    });

    it('counts estimates within 10 % without overflowing', () => {
      assert.strictEqual(statsOf([-1.7e308, 1.05e308], 1e308).withinTenPercent, 1);
      assert.strictEqual(statsOf([-0, 0], 0).withinTenPercent, 2);
    });
  });
});

describe('Extreme multiple-choice answers', () => {
  const CASES = [
    [[], [], 'no option: "I don\'t know"'],
    [[0], [0]], [[2, 0], [0, 2]], [[0, 0], [0], 'a repeated option counts once'],
    [[-0], [0], '-0 is 0'], [[1.0], [1]],
    [[0, 0, 0, 0], null, 'more entries than options'],
    [[3], null], [[-1], null], [[0.5], null], [[2 ** 31], null], [[Number.MAX_SAFE_INTEGER + 2], null],
    [['0'], null], [[null], null], [[NaN], null], [[Infinity], null], [[[0]], null], [[{}], null],
    [Array.from({ length: 10_000 }, () => 0), null]
  ];
  for (const [answer, expected, why = ''] of CASES) {
    it(`${expected ? 'accepts' : 'refuses'} ${label(answer)} ${why}`, () => {
      const { room, participants: [p] } = openRoom(QUESTIONS['multiple-choice']);
      const result = room.validateAnswer(answer, p.id);
      assert.strictEqual(result.valid, expected !== null);
      if (expected) assert.deepStrictEqual(result.answer, expected);
    });
  }
  for (const value of EXTREME_JSON.filter((v) => !Array.isArray(v))) {
    it(`refuses ${label(value)}, which is no list`, () => {
      const { room, participants: [p] } = openRoom(QUESTIONS['multiple-choice']);
      assert.strictEqual(room.validateAnswer(value, p.id).valid, false);
    });
  }
});

describe('Extreme ordering answers', () => {
  const CASES = [
    [[0, 1, 2], true], [[2, 1, 0], true], [[-0, 2, 1], true],
    [[], false], [[0, 1], false], [[0, 1, 2, 3], false], [[0, 0, 1], false], [[0, 1, 1.5], false],
    [[0, 1, -1], false], [[0, 1, 3], false], [['0', '1', '2'], false], [[0, 1, NaN], false],
    [[0, 1, Infinity], false], [[0, 1, null], false], [Array.from({ length: 10_000 }, (_, i) => i), false]
  ];
  for (const [answer, valid] of CASES) {
    it(`${valid ? 'accepts' : 'refuses'} ${label(answer)}`, () => {
      const { room, participants: [p] } = openRoom(QUESTIONS.ordering);
      assert.strictEqual(room.validateAnswer(answer, p.id).valid, valid);
    });
  }
  for (const value of EXTREME_JSON.filter((v) => !Array.isArray(v))) {
    it(`refuses ${label(value)}, which is no list`, () => {
      const { room, participants: [p] } = openRoom(QUESTIONS.ordering);
      assert.strictEqual(room.validateAnswer(value, p.id).valid, false);
    });
  }
});

describe('Extreme short answers', () => {
  const question = QUESTIONS['short-answer'];
  const { maxLength } = answerLengths(question);

  for (const text of EXTREME_STRINGS) {
    it(`handles ${label(text)} without breaking scoring, statistics or matching`, () => {
      const { room, participants } = openRoom(question, { count: 2 });
      const result = room.validateAnswer(text, participants[0].id);
      if (result.valid) {
        // What is accepted is what the page would let through.
        assert.ok(result.answer.trim() === result.answer && result.answer !== '');
        assert.ok(!/\p{Cc}/u.test(result.answer), 'no control characters');
        assert.ok(measuredLength(result.answer) <= maxLength, 'no longer than the limit');
      } else {
        assert.strictEqual(result.code, 'invalid_answer');
      }
      room.submitAnswer(participants[0].id, text);
      room.submitAnswer(participants[1].id, 'Ada Lovelace');
      const results = room.state === 'results' ? room.scoreQuestion(question) : room.endQuestion();
      assertEverythingFinite(room, participants, results, label(text));
      assert.strictEqual(typeof matchesAcceptedAnswer(question, text), 'boolean');
      assert.doesNotThrow(() => groupAnswers([{ answer: text }, { answer: text }]));
    });
  }

  it('measures the length as the page does, at the limit and one past it', () => {
    const { room, participants: [p] } = openRoom(question);
    assert.strictEqual(room.validateAnswer('x'.repeat(maxLength), p.id).valid, true);
    assert.strictEqual(room.validateAnswer('x'.repeat(maxLength + 1), p.id).valid, false);
    // Runs of spaces count once, as on the page; the raw bound is four times the limit.
    assert.strictEqual(room.validateAnswer(`a${' '.repeat(3 * maxLength)}b`, p.id).valid, true);
    assert.strictEqual(room.validateAnswer(`a${' '.repeat(4 * maxLength)}b`, p.id).valid, false);
  });

  it('accepts an answer typed with separate accents that the page lets through', () => {
    // Vietnamese: each letter with two accents, three characters each until
    // NFC composes them; three times the limit raw, within it once composed.
    const vietnamese = { type: 'short-answer', text: 'Name it', acceptedAnswers: ['\u1EC7\u1EC7\u1EC7\u1EC7\u1EC7\u1EC7\u1EC7\u1EC7\u1EC7\u1EC7'] };
    const typed = 'e\u0323\u0302'.repeat(10);
    assert.ok(typed.length > 2 * answerLengths(vietnamese).maxLength);
    const { room, participants: [p] } = openRoom(vietnamese);
    assert.strictEqual(room.validateAnswer(typed, p.id).valid, true);
    assert.strictEqual(matchesAcceptedAnswer(vietnamese, typed), true);
  });

  it('does not count an invisible character between a letter and its accent', () => {
    // A zero-width space keeps NFC from composing the a and its accent, unless
    // it is removed first; then the answer is "\u00E1b", two characters.
    const exact = { type: 'short-answer', text: 'Name it', acceptedAnswers: ['\u00E1b'], match: 'exact' };
    const typed = 'a\u200B\u0301b';
    assert.strictEqual(measuredLength(typed), 2);
    const { room, participants: [p] } = openRoom(exact);
    assert.strictEqual(room.validateAnswer(typed, p.id).valid, true);
    room.submitAnswer(p.id, typed);
    const results = room.state === 'results' ? room.scoreQuestion(exact) : room.endQuestion();
    assert.strictEqual(results.scores.get(p.id), 100);
  });

  for (const value of EXTREME_JSON.filter((v) => typeof v !== 'string')) {
    it(`refuses ${label(value)}, which is no text`, () => {
      const { room, participants: [p] } = openRoom(question);
      assert.strictEqual(room.validateAnswer(value, p.id).valid, false);
    });
  }
});

describe('Extreme names', () => {
  for (const name of [...EXTREME_STRINGS, ...EXTREME_JSON]) {
    it(`checks ${label(name)} without throwing, and accepts only a well-formed name`, () => {
      const result = validateName(name);
      if (!result.valid) {
        assert.match(result.code, /^name_/);
        return;
      }
      assert.strictEqual(result.name, result.name.trim());
      assert.ok(nameLength(result.name) >= NAME_MIN_LENGTH && nameLength(result.name) <= NAME_MAX_LENGTH);
      assert.ok(NAME_PATTERN.test(result.name));
      assert.deepStrictEqual(validateName(result.name), result, 'checking an accepted name again changes nothing');
    });
  }

  const BOUNDARIES = [
    ['A', false], ['Al', true], ['A'.repeat(NAME_MAX_LENGTH), true], ['A'.repeat(NAME_MAX_LENGTH + 1), false],
    [' Al ', true], ['12345', false], ['123456', true], ['1'.repeat(16), true], ['1'.repeat(17), false],
    ['Al1', false], ['-Al', false], ["Al'", false], ['A l', true], ['A\u00A0l', false]
  ];
  for (const [name, valid] of BOUNDARIES) {
    it(`${valid ? 'accepts' : 'refuses'} ${label(name)}`, () => {
      assert.strictEqual(validateName(name).valid, valid);
    });
  }
});

describe('Extreme consent values', () => {
  for (const value of [...EXTREME_JSON, 'true', 'false', 1, 0]) {
    it(`records ${label(value)} only if it is a boolean`, () => {
      const room = new Room('ABC123', 'token', { title: 'T', recordResults: 'named', questions: [QUESTIONS.estimation] });
      const p = room.addParticipant(ws(), 'Alice');
      assert.strictEqual(room.setConsent(p.id, value), typeof value === 'boolean');
      assert.strictEqual(p.consent, value === true);
    });
  }
});

describe('Extreme room codes, resume tokens and practice quiz ids', () => {
  const manager = new RoomManager();
  const { room } = manager.openRoom('presenter-token', { title: 'T', questions: [QUESTIONS.estimation] });
  const p = room.addParticipant(ws(), 'Alice');
  const token = room.resumeTokenFor(p.id);
  const catalog = new PracticeCatalog({ entries: new Map([['quiz', { id: 'quiz' }]]) });

  for (const value of [...EXTREME_STRINGS, ...EXTREME_JSON, ...EXTREME_NUMBERS]) {
    it(`finds nothing for ${label(value)}`, () => {
      assert.strictEqual(manager.getRoom(value), undefined);
      assert.strictEqual(room.reattachParticipant(value, ws()), null);
      assert.strictEqual(catalog.get(value), undefined);
    });
  }

  it('finds nothing for a near miss of a real code or token', () => {
    for (const near of [room.roomId.toLowerCase(), ` ${room.roomId}`, `${room.roomId}\u0000`, room.roomId.normalize('NFKD')]) {
      if (near !== room.roomId) assert.strictEqual(manager.getRoom(near), undefined, label(near));
    }
    for (const near of [token.slice(1), `${token} `, token.toUpperCase(), [token], { toString: () => token }]) {
      assert.strictEqual(room.reattachParticipant(near, ws()), null, label(near));
    }
    assert.strictEqual(catalog.get(['quiz']), undefined);
    assert.strictEqual(catalog.get('QUIZ'), undefined);
  });
});

describe('Extreme exam messages', () => {
  const exam = () => {
    const room = new Room('ABC123', 'token', {
      title: 'T', mode: 'exam', examMinutes: 10, questions: [QUESTIONS['multiple-choice'], QUESTIONS.banded, QUESTIONS['short-answer'], QUESTIONS.ordering]
    });
    const p = room.addParticipant(ws(), 'Alice');
    room.startExam();
    return { room, id: p.id, lane: room.exam.lanes.get(p.id) };
  };
  const values = [...EXTREME_STRINGS, ...EXTREME_JSON, ...EXTREME_NUMBERS];

  for (const value of values) {
    // 0 and -0 are the first position.
    if (value !== 0) it(`stays on the open question when the position is ${label(value)}`, () => {
      const { room, id, lane } = exam();
      assert.strictEqual(room.exam.save(id, value, null), 'moved');
      assert.strictEqual(room.exam.advance(id, value, null), 'moved');
      assert.strictEqual(lane.position, 0);
      assert.strictEqual(lane.answers.size, 0);
      room.clearExamTimers();
    });

    it(`takes ${label(value)} as an answer only if it is one, and ends with finite results`, () => {
      const { room, id, lane } = exam();
      for (let position = 0; position < room.exam.total; position++) {
        const outcome = room.exam.advance(id, position, value);
        if (outcome === 'invalid') {
          assert.strictEqual(lane.answers.has(lane.order[position]), false, 'a refused answer is not stored');
          room.exam.advance(id, position, null);
        }
      }
      assert.strictEqual(lane.position, room.exam.total - 1);
      room.finishExam();
      assert.deepStrictEqual(nonFiniteNumbers({ result: room.getExamResult(id), statistics: room.getStatistics() }), []);
    });

    it(`gives nobody extra time of ${label(value)} minutes, unless it is a whole number that fits`, () => {
      const { room, id } = exam();
      const fits = Number.isInteger(value) && value >= 0 && value <= 590;
      for (const who of [null, id]) assert.strictEqual(room.exam.setExtraMinutes(who, value) === null, fits);
      room.clearExamTimers();
    });
  }
});
