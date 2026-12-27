/**
 * The server must survive anything a client can say to it.
 *
 * This file is deliberately not a unit test of any one function. It is the
 * standing answer to a question with a bad failure mode: "can a message from
 * the outside stop this process?" A crash here does not spoil one quiz, it ends
 * every lecture running on the host -- so the property is asserted directly:
 * throw the garbage, then check the server is still answering.
 *
 * The bug that prompted it: a multiple-choice question with no `correctIndices`
 * reached the scorer through the auto-end `setTimeout`, where a throw has no
 * caller, and Node exited.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { WebSocket } from 'ws';
import { createHash } from 'crypto';
import { createQuizServer, MAX_QUIZ_SIZE } from '../src/server.js';
import { PROTOCOL_VERSION } from '@lecturedoc2/quizzy/protocol';
import { loopbackHost, originFor } from './loopback.js';
import { buildPracticeCatalog } from '../src/practice-catalog.js';
import { prepareQuiz } from '../src/quiz-pipeline.js';
import { RAW_NUMBER_LITERALS, EXTREME_STRINGS, EXTREME_JSON } from './extreme-values.js';

const VALID_QUIZ = {
  title: 'Still Alive',
  questions: [
    { type: 'multiple-choice', text: 'q', options: ['a', 'b'], correctIndices: [0] }
  ]
};

const tokenFor = (name, quiz = VALID_QUIZ) =>
  createHash('sha256').update(`${name} ${JSON.stringify(quiz)}`).digest('hex');

/** Quizzes that are wrong in ways the runtime used to assume away. */
const MALFORMED_QUIZZES = {
  'null': null,
  'a string': 'not a quiz',
  'a number': 42,
  'an array': [{ type: 'multiple-choice' }],
  'no questions key': { title: 'T' },
  'questions as a string': { questions: 'lots' },
  'no questions at all': { questions: [] },
  'a null question': { questions: [null] },
  'a question that is a string': { questions: ['q1'] },
  'an unknown question type': { questions: [{ type: 'essay', text: 'discuss' }] },
  'a missing type': { questions: [{ text: 'q', options: ['a', 'b'] }] },
  // The original crash: valid enough to look like a question, fatal at scoring.
  'no correctIndices':
    { questions: [{ type: 'multiple-choice', text: 'q', options: ['a', 'b'], timeLimit: 1 }] },
  'correctIndices as a number':
    { questions: [{ type: 'multiple-choice', text: 'q', options: ['a', 'b'], correctIndices: 0 }] },
  'correctIndices out of range':
    { questions: [{ type: 'multiple-choice', text: 'q', options: ['a', 'b'], correctIndices: [7] }] },
  'a string in correctIndices':
    { questions: [{ type: 'multiple-choice', text: 'q', options: ['a', 'b'], correctIndices: ['0'] }] },
  'options that are not an array':
    { questions: [{ type: 'multiple-choice', text: 'q', options: 'a,b', correctIndices: [0] }] },
  'options holding objects':
    { questions: [{ type: 'multiple-choice', text: 'q', options: [{}, {}], correctIndices: [0] }] },
  'a single option':
    { questions: [{ type: 'multiple-choice', text: 'q', options: ['a'], correctIndices: [0] }] },
  'an estimation with no answer': { questions: [{ type: 'estimation', text: 'q' }] },
  'an unnumeric estimation answer':
    { questions: [{ type: 'estimation', text: 'q', correctAnswer: 'about ten' }] },
  'a string timeLimit':
    { questions: [{ type: 'estimation', text: 'q', correctAnswer: 1, timeLimit: 'soon' }] },
  'a negative timeLimit':
    { questions: [{ type: 'estimation', text: 'q', correctAnswer: 1, timeLimit: -5 }] },
  // Not Infinity: JSON.stringify turns that into null, which legitimately
  // means "no time limit". A finite absurdity is what actually travels.
  'an absurd timeLimit':
    { questions: [{ type: 'estimation', text: 'q', correctAnswer: 1, timeLimit: 1e12 }] },
  'text that is an object':
    { questions: [{ type: 'estimation', text: { toString: 1 }, correctAnswer: 1 }] },
  '4000 questions':
    { questions: Array.from({ length: 4000 }, () => ({ type: 'estimation', text: 'q', correctAnswer: 1 })) },
  '2000 options':
    { questions: [{ type: 'multiple-choice', text: 'q', options: Array(2000).fill('x'), correctIndices: [0] }] }
};

/** A practice quiz scored by wide bands around an answer near the largest double. */
const BANDED_QUIZ = {
  title: 'Banded',
  questions: [{
    type: 'estimation', text: 'How far?', correctAnswer: 1e308, timeLimit: 30,
    bands: [{ within: 5, points: 100 }, { within: 200, points: 40 }]
  }]
};

/** Every kind of question, so that each kind of answer meets the extremes. */
const EVERY_KIND_QUIZ = {
  title: 'Every kind',
  questions: [
    { type: 'estimation', text: 'Ranked', correctAnswer: -1e308 },
    { type: 'estimation', text: 'Banded', correctAnswer: 1e308, bands: [{ within: 200, points: 100 }] },
    { type: 'multiple-choice', text: 'Which?', options: ['a', 'b', 'c'], correctIndices: [0], randomOrder: true },
    { type: 'short-answer', text: 'Name it', acceptedAnswers: ['Ada Lovelace'] },
    { type: 'ordering', text: 'Sort', options: ['1', '2', '3'] }
  ]
};

/** Raw frames that are not well-formed anything. */
const MALFORMED_MESSAGES = [
  '', ' ', 'null', 'undefined', '[]', '{}', '42', '"a string"', 'true',
  'not json at all', '{"type":', '{"type":null}', '{"type":42}', '{"type":[]}',
  '{"type":"create_room"}',
  '{"type":"join_room"}',
  '{"type":"submit_answer","answer":{"a":1}}',
  '{"type":"submit_answer","answer":[1,2,3]}',
  '{"type":"next_question"}',
  '{"type":"end_game"}',
  '{"type":"control_connect"}',
  '{"type":"room_status"}',
  '{"type":"kick"}',
  '{"type":"__proto__"}',
  '{"type":"constructor"}',
  '{"type":"toString"}',
  JSON.stringify({ type: 'create_room', presenterToken: null, quiz: VALID_QUIZ }),
  JSON.stringify({ type: 'create_room', presenterToken: 'short', quiz: VALID_QUIZ }),
  JSON.stringify({ type: 'join_room', roomId: null, name: null }),
  JSON.stringify({ type: 'join_room', roomId: {}, name: [] }),
  '{"type":"rejoin_room"}',
  JSON.stringify({ type: 'rejoin_room', protocolVersion: PROTOCOL_VERSION, roomId: null, resumeToken: null }),
  JSON.stringify({ type: 'rejoin_room', protocolVersion: PROTOCOL_VERSION, roomId: {}, resumeToken: { length: 43 } }),
  JSON.stringify({ type: 'rejoin_room', protocolVersion: PROTOCOL_VERSION, roomId: '__proto__', resumeToken: '__proto__' }),
  JSON.stringify({ type: 'rejoin_room', protocolVersion: PROTOCOL_VERSION, roomId: 'ABCDEF', resumeToken: 'x'.repeat(10000) }),
  '{"type":"create_room","quiz":{"a":' + '['.repeat(200) + '}}'
];

describe('The server survives hostile input', () => {
  let quizServer;
  let port;
  const host = loopbackHost();
  const sockets = [];

  before(async () => {
    const { catalog: practiceCatalog } = await buildPracticeCatalog({
      resultsSeconds: 60,
      quizzes: [{ id: 'banded', file: 'banded.json' }]
    }, () => BANDED_QUIZ, { prepareQuiz });
    quizServer = createQuizServer({
      // Generous, so that the rate limiter is not what makes this test pass.
      limits: {
        maxMessagesPerWindow: 100000, maxFailedAttemptsPerWindow: 100000, maxRoomsPerIp: 100000,
        maxPracticeGamesPerIp: 100000
      },
      heartbeatIntervalMs: 60000,
      practiceCatalog
    });
    port = await quizServer.listen(0, host);
  });

  after(async () => {
    for (const ws of sockets) {
      try { ws.terminate(); } catch { /* already gone */ }
    }
    await quizServer.close();
  });

  async function connect() {
    const ws = new WebSocket(`${originFor('ws', host, port)}/ws`);
    sockets.push(ws);
    ws.inbox = [];
    ws.on('error', () => { /* an intentionally rejected frame closes the socket */ });
    ws.on('message', (data) => {
      try { ws.inbox.push(JSON.parse(data)); } catch { ws.inbox.push({ type: 'unparseable' }); }
    });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    return ws;
  }

  const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * The first message of `type` in the inbox, as soon as it arrives.
   *
   * Waits for the message rather than a fixed time: a room is rendered by a
   * fresh worker process, which takes tens of milliseconds here and can take
   * several times that on a busy CI runner.
   */
  function waitForMessage(ws, type, what, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      const poll = setInterval(() => {
        const hit = ws.inbox.find((m) => m.type === type);
        if (hit) { clearTimeout(deadline); clearInterval(poll); resolve(hit); }
      }, 10);
      const deadline = setTimeout(() => {
        clearInterval(poll);
        reject(new Error(`no ${type} within ${timeoutMs} ms: ${what}`));
      }, timeoutMs);
    });
  }

  /** The liveness check: a fresh client can still open a real room. */
  async function assertServerStillWorks(what) {
    const ws = await connect();
    ws.send(JSON.stringify({
      type: 'create_room',
      protocolVersion: PROTOCOL_VERSION,
      presenterToken: tokenFor(`survivor-${what}`),
      quiz: VALID_QUIZ
    }));
    const created = await waitForMessage(ws, 'room_created', `the server stopped answering after ${what}`);
    assert.ok(created.roomId, `the server should still create rooms after ${what}`);
    ws.close();
  }

  for (const [label, quiz] of Object.entries(MALFORMED_QUIZZES)) {
    it(`refuses a quiz with ${label} instead of dying`, async () => {
      const ws = await connect();
      ws.send(JSON.stringify({
        type: 'create_room',
        protocolVersion: PROTOCOL_VERSION,
        presenterToken: tokenFor(`bad-${label}`),
        quiz
      }));
      await settle(150);

      const created = ws.inbox.find((m) => m.type === 'room_created');
      const error = ws.inbox.find((m) => m.type === 'error');
      assert.ok(!created, `a quiz with ${label} must not create a room`);
      assert.ok(error, `a quiz with ${label} should be refused with a message`);
      assert.match(error.message, /\S/, 'the refusal should say something');

      ws.close();
      await assertServerStillWorks(`a quiz with ${label}`);
    });
  }

  it('does not let a quiz reach Object.prototype', async () => {
    // The payload below is a perfectly good quiz, so it is expected to be
    // accepted -- the property under test is that carrying a `__proto__` key
    // through parsing, sanitizing and rendering pollutes nothing.
    const ws = await connect();
    ws.send('{"type":"create_room","protocolVersion":' + PROTOCOL_VERSION +
      ',"presenterToken":"' + tokenFor('pollution') + '"' +
      ',"quiz":{"questions":[{"type":"estimation","text":"q","correctAnswer":1}]' +
      ',"__proto__":{"polluted":true}}}');
    await settle(150);

    assert.strictEqual({}.polluted, undefined, 'Object.prototype must be untouched');
    assert.strictEqual(({}).constructor, Object, 'Object.prototype.constructor must be untouched');
    await assertServerStillWorks('a prototype-pollution attempt');
  });

  it('shrugs off every malformed message', async () => {
    const ws = await connect();
    for (const raw of MALFORMED_MESSAGES) ws.send(raw);
    await settle(300);
    await assertServerStillWorks(`${MALFORMED_MESSAGES.length} malformed messages`);
  });

  it('shrugs off garbage from a participant inside a live room', async () => {
    const presenter = await connect();
    presenter.send(JSON.stringify({
      type: 'create_room',
      protocolVersion: PROTOCOL_VERSION,
      presenterToken: tokenFor('live-room'),
      quiz: VALID_QUIZ
    }));
    const { roomId } = await waitForMessage(presenter, 'room_created', 'setup: the room should exist');
    assert.ok(roomId, 'setup: the room should have an id');

    const participant = await connect();
    participant.send(JSON.stringify({
      type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomId, name: 'Ada'
    }));
    await waitForMessage(participant, 'joined', 'setup: the participant should join');
    presenter.send(JSON.stringify({ type: 'start_game' }));
    await waitForMessage(participant, 'question', 'setup: the game should start');

    // A joined participant reaches further into the room code than a stranger.
    for (const raw of MALFORMED_MESSAGES) participant.send(raw);
    for (const answer of [null, {}, [], 'x', [1.5], [-1], [999], [NaN], Infinity, [[0]], true]) {
      participant.send(JSON.stringify({ type: 'submit_answer', answer }));
    }
    await settle(300);

    await assertServerStillWorks('garbage from a joined participant');
  });

  it('refuses an oversized message without falling over', async () => {
    const ws = await connect();
    const closed = new Promise((resolve) => ws.once('close', resolve));
    // Past `maxPayload`, so ws rejects the frame before any handler sees it.
    ws.send(JSON.stringify({
      type: 'create_room',
      protocolVersion: PROTOCOL_VERSION,
      presenterToken: tokenFor('huge'),
      quiz: { title: 'x'.repeat(MAX_QUIZ_SIZE + 1024), questions: [] }
    }));
    await closed;
    await assertServerStillWorks('an oversized message');
  });

  it('survives a question whose auto-end timer fires', async () => {
    // The original crash needed the *timer* to run, not merely the message to
    // arrive. A rejected quiz never gets that far, so this drives the whole
    // path rather than only proving that validation refused something.
    const ws = await connect();
    ws.send(JSON.stringify({
      type: 'create_room',
      protocolVersion: PROTOCOL_VERSION,
      presenterToken: tokenFor('timer'),
      quiz: {
        title: 'Timed',
        questions: [{
          type: 'multiple-choice', text: 'q', options: ['a', 'b'],
          correctIndices: [0], timeLimit: 1
        }]
      }
    }));
    await waitForMessage(ws, 'room_created', 'setup: the room should exist');

    ws.send(JSON.stringify({ type: 'start_game' }));
    await waitForMessage(ws, 'question_results', 'the timer should close and score the question');

    await assertServerStillWorks('an auto-ended question');
  });

  /**
   * Every literal and JSON value of extreme-values.js, as an answer to every
   * kind of question, as raw frames: `1e999` arrives as Infinity, and only a
   * raw frame can send it. A fourth participant never answers, so that each
   * question stays open for all of them.
   */
  it('takes extreme answers to every kind of question, and the export stays finite', async () => {
    const presenter = await connect();
    presenter.send(JSON.stringify({
      type: 'create_room', protocolVersion: PROTOCOL_VERSION, presenterToken: tokenFor('every-kind', EVERY_KIND_QUIZ),
      quiz: EVERY_KIND_QUIZ
    }));
    const { roomId } = await waitForMessage(presenter, 'room_created', 'setup: the room should exist');

    const students = [];
    for (const name of ['Ada', 'Grace', 'Edsger', 'Barbara']) {
      const student = await connect();
      student.send(JSON.stringify({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomId, name }));
      await waitForMessage(student, 'joined', `setup: ${name} should join`);
      students.push(student);
    }
    presenter.send(JSON.stringify({ type: 'start_game' }));

    // What each of the first three ends with, so that something valid is scored.
    const LAST = [
      ['1.7976931348623157e308', '-1e308', '0'],
      ['-1.7e308', '1.7976931348623157e308', '1e-400'],
      ['[2]', '[0,0]', '[]'],
      ['"Ada Lovelace"', `"${'x'.repeat(5)}"`, '"=1+1"'],
      ['[2,1,0]', '[0,1,2]', '[1,0,2]']
    ];
    const frames = [
      ...RAW_NUMBER_LITERALS, ...RAW_NUMBER_LITERALS.map((n) => `[${n}]`), ...RAW_NUMBER_LITERALS.map((n) => `[${n},0,1]`),
      ...EXTREME_STRINGS.map((s) => JSON.stringify(s)),
      ...EXTREME_JSON.filter((v) => v !== undefined).map((v) => JSON.stringify(v))
    ];
    for (let q = 0; q < EVERY_KIND_QUIZ.questions.length; q++) {
      await waitForMessage(students[3], 'question', `question ${q + 1} should open`);
      students[3].inbox.length = 0;
      for (const [i, student] of students.slice(0, 3).entries()) {
        for (const answer of [...frames, LAST[q][i]]) student.send(`{"type":"submit_answer","answer":${answer}}`);
      }
      await settle(200);
      presenter.send(JSON.stringify({ type: 'end_question' }));
      await waitForMessage(students[3], 'results', `question ${q + 1} should close`);
      presenter.send(JSON.stringify({ type: 'next_question' }));
    }
    await settle(200);

    presenter.send(JSON.stringify({ type: 'export_results' }));
    const { statistics } = await waitForMessage(presenter, 'results_export', 'the export should come');
    const [ranked, banded, choice, short, ordering] = statistics.questions;
    // JSON turns Infinity and NaN into null; a number that became null is the bug.
    for (const stats of [ranked, banded]) {
      for (const key of ['min', 'max', 'mean', 'median', 'withinTenPercent']) {
        assert.strictEqual(typeof stats[key], 'number', `${stats.text}: ${key} is ${stats[key]}`);
      }
    }
    assert.strictEqual(ranked.mean, (Number.MAX_VALUE - 1e308) / 3);
    assert.deepStrictEqual(banded.bands, [{ within: 200, points: 100, count: 2 }],
      '-1.7e308 is 270 % off 1e308; the largest double and 1e-400 (which is 0) are within 200 %');
    assert.strictEqual(choice.responseCount, 3);
    assert.strictEqual(short.responseCount, 3);
    assert.strictEqual(ordering.responseCount, 3);
    const ended = presenter.inbox.find((m) => m.type === 'game_ended') ??
      await waitForMessage(presenter, 'game_ended', 'the game should have ended');
    assert.ok(ended.leaderboard.every((entry) => Number.isFinite(entry.score)), 'every score is a number');
    await assertServerStillWorks('extreme answers to every kind of question');
  });

  /** The same frames in every field of every exam message, from a student and from a stranger. */
  it('takes extreme values in every exam message, and tells no result', async () => {
    const quiz = {
      ...EVERY_KIND_QUIZ,
      mode: 'exam',
      examMinutes: 5,
      questions: EVERY_KIND_QUIZ.questions
        .map(({ timeLimit, ...question }) => question)
        .map((question) => question.type === 'estimation' ? { ...question, bands: [{ within: 10, points: 100 }] }
          : question.type === 'multiple-choice' ? { ...question, randomOrder: true } : question)
    };
    const presenter = await connect();
    presenter.send(JSON.stringify({
      type: 'create_room', protocolVersion: PROTOCOL_VERSION, presenterToken: tokenFor('exam', quiz), quiz
    }));
    const { roomId } = await waitForMessage(presenter, 'room_created', 'setup: the exam should be accepted');
    const student = await connect();
    student.send(JSON.stringify({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomId, name: 'Ada' }));
    await waitForMessage(student, 'joined', 'setup: Ada should join');
    presenter.send(JSON.stringify({ type: 'start_game' }));
    await waitForMessage(student, 'exam_question', 'the exam should start');
    student.inbox.length = 0;

    const stranger = await connect();
    const values = [
      ...RAW_NUMBER_LITERALS, ...EXTREME_STRINGS.map((s) => JSON.stringify(s)),
      ...EXTREME_JSON.filter((v) => v !== undefined).map((v) => JSON.stringify(v))
    ];
    for (const value of values) {
      for (const type of ['exam_answer', 'exam_next', 'exam_end']) {
        // Never a position that is right, so that the exam goes on.
        for (const ws of [student, stranger]) {
          ws.send(`{"type":"${type}","position":"${type}","answer":${value},"revision":${value}}`);
        }
      }
      student.send(`{"type":"exam_answer","position":0,"answer":${value},"revision":${value}}`);
      // The lecturer's messages, from somebody who is not the lecturer.
      student.send(`{"type":"exam_extra_time","participantId":null,"minutes":${value}}`);
      stranger.send(`{"type":"admit_participant","requestId":${value},"seat":${value}}`);
      presenter.send(`{"type":"admit_participant","requestId":${value},"seat":${value}}`);
      presenter.send(`{"type":"refuse_participant","requestId":${value}}`);
      presenter.send(`{"type":"exam_extra_time","participantId":${value === 'null' ? 1 : value},"minutes":${value}}`);
    }
    await settle(300);
    const kinds = new Set(student.inbox.map((m) => m.type));
    for (const type of kinds) {
      assert.ok(['exam_saved', 'exam_question', 'error'].includes(type), `a student got ${type}`);
    }
    assert.ok(student.inbox.filter((m) => m.type === 'exam_question').every((m) => m.position === 0));
    assert.deepStrictEqual(stranger.inbox.filter((m) => m.type.startsWith('exam')), []);

    student.send('{"type":"exam_end","position":0,"answer":null}');
    const { score } = await waitForMessage(student, 'game_ended', 'the exam should end');
    assert.strictEqual(score, 0);
    await assertServerStillWorks('extreme exam messages');
  });

  it('echoes consent only as a boolean, whatever is sent', async () => {
    const quiz = { ...VALID_QUIZ, recordResults: 'named' };
    const presenter = await connect();
    presenter.send(JSON.stringify({
      type: 'create_room', protocolVersion: PROTOCOL_VERSION, presenterToken: tokenFor('consent', quiz), quiz
    }));
    const { roomId } = await waitForMessage(presenter, 'room_created', 'setup: the room should exist');
    const student = await connect();
    student.send(JSON.stringify({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomId, name: 'Ada' }));
    await waitForMessage(student, 'joined', 'setup: the student should join');

    for (const value of [...RAW_NUMBER_LITERALS, '"true"', 'null', '[]', '{}', '[true]', 'true', 'false']) {
      student.send(`{"type":"set_consent","consent":${value}}`);
    }
    await settle(200);
    const echoed = student.inbox.filter((m) => m.type === 'consent_updated').map((m) => m.consent);
    assert.deepStrictEqual(echoed, [true, false]);
  });

  it('lets a name typed with separate accents join as the composed name', async () => {
    const presenter = await connect();
    presenter.send(JSON.stringify({
      type: 'create_room', protocolVersion: PROTOCOL_VERSION, presenterToken: tokenFor('nfd'), quiz: VALID_QUIZ
    }));
    const { roomId } = await waitForMessage(presenter, 'room_created', 'setup: the room should exist');
    const student = await connect();
    const accent = String.fromCharCode(0x301);
    student.send(JSON.stringify({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomId, name: `Jose${accent} Mun${String.fromCharCode(0x303)}oz` }));
    await waitForMessage(student, 'joined', 'the name should be accepted');
    const { name } = await waitForMessage(presenter, 'participant_joined', 'the presenter should hear of it');
    assert.strictEqual(name, `Jose${accent} Mun${String.fromCharCode(0x303)}oz`.normalize('NFC'));
  });

  it('tries every extreme name and room code without falling over', async () => {
    const presenter = await connect();
    presenter.send(JSON.stringify({
      type: 'create_room', protocolVersion: PROTOCOL_VERSION, presenterToken: tokenFor('names'), quiz: VALID_QUIZ
    }));
    const { roomId } = await waitForMessage(presenter, 'room_created', 'setup: the room should exist');
    const values = [...EXTREME_STRINGS, ...EXTREME_JSON.filter((v) => v !== undefined)];
    for (const value of values) {
      const ws = await connect();
      for (const type of ['join_room', 'room_status', 'rejoin_room', 'start_practice']) {
        ws.send(JSON.stringify({
          type, protocolVersion: PROTOCOL_VERSION, roomId: type === 'join_room' ? roomId : value,
          name: value, resumeToken: value, quizId: value
        }));
      }
      ws.close();
    }
    await settle(300);
    await assertServerStillWorks('extreme names and room codes');
  });

  it('scores a practice estimate near the largest double by its band', async () => {
    const ws = await connect();
    ws.send(JSON.stringify({ type: 'start_practice', protocolVersion: PROTOCOL_VERSION, quizId: 'banded' }));
    await waitForMessage(ws, 'question', 'the practice game should start');
    ws.send('{"type":"submit_answer","answer":1e999}');
    ws.send('{"type":"submit_answer","answer":-1.7e308}');
    const { feedback } = await waitForMessage(ws, 'results', 'the answer should be scored');
    assert.strictEqual(feedback.points, 0, '-1.7e308 is 270 % off 1e308');
    ws.send(JSON.stringify({ type: 'practice_next' }));
    const { summary } = await waitForMessage(ws, 'game_ended', 'the game should end');
    assert.deepStrictEqual(summary, { score: 0, maxScore: 100, correct: 0, total: 1 });
  });
});
