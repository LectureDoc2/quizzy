/**
 * Integration tests for practice mode: a student playing a catalog quiz alone,
 * with the server running the game.
 *
 * Driven over real WebSockets against the real server, like server.test.js.
 * The results screen is shortened through the catalog's resultsSeconds, so a
 * whole game takes a fraction of a second.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { WebSocket } from 'ws';
import { createQuizServer, GENERIC_REJECTION, PRACTICE_UNAVAILABLE } from '../src/server.js';
import { buildPracticeCatalog } from '../src/practice-catalog.js';
import { PracticeStats } from '../src/practice-stats.js';
// In-process: these tests are about practice games, not rendering, and build
// a catalog before every test. render-sandbox.test.js covers the sandbox.
import { prepareQuiz } from '../src/quiz-pipeline.js';
import { PROTOCOL_VERSION } from '@lecturedoc2/quizzy/protocol';
import { loopbackHost, originFor } from './loopback.js';

const HANDSHAKE_TYPES = new Set([
  'create_room', 'join_room', 'rejoin_room', 'control_connect', 'room_status', 'start_practice'
]);

const withProtocolVersion = (msg) =>
  HANDSHAKE_TYPES.has(msg.type) && msg.protocolVersion === undefined
    ? { protocolVersion: PROTOCOL_VERSION, ...msg }
    : msg;

const QUIZZES = {
  'two.json': {
    title: 'Two Questions',
    questions: [
      { type: 'multiple-choice', text: 'Which?', options: ['A', 'B', 'C'], correctIndices: [0, 2], timeLimit: 30 },
      { type: 'estimation', text: 'How many?', correctAnswer: 84, timeLimit: 30 }
    ]
  },
  'timed.json': {
    title: 'Timed',
    questions: [{ type: 'multiple-choice', text: 'Quick!', options: ['A', 'B'], correctIndices: [1], timeLimit: 0.2 }]
  }
};

/** A catalog whose results screens last `resultsSeconds`. */
async function catalog(resultsSeconds) {
  return (await buildPracticeCatalog({
    resultsSeconds,
    quizzes: [
      { id: 'two', category: 'Tests', file: 'two.json', description: 'Two of them' },
      { id: 'timed', file: 'timed.json' }
    ]
  }, (file) => QUIZZES[file], { prepareQuiz })).catalog;
}

const SHORT = 0.08;
const LONG = 60;

describe('Practice mode (server, real sockets)', () => {
  let quizServer;
  let port;
  const host = loopbackHost();
  const sockets = [];
  const practiceStats = new PracticeStats();

  before(async () => {
    quizServer = createQuizServer({
      limits: { maxPracticeGamesPerIp: 3, maxRoomsPerIp: 1 },
      heartbeatIntervalMs: 60_000,
      practiceStats
    });
    port = await quizServer.listen(0, host);
  });

  after(async () => {
    for (const ws of sockets) {
      try { ws.terminate(); } catch { /* already gone */ }
    }
    await quizServer.close();
  });

  beforeEach(async () => {
    for (const roomId of [...quizServer.roomManager.rooms.keys()]) {
      quizServer.roomManager.removeRoom(roomId);
    }
    // After the rooms: removing an unfinished game counts it as abandoned.
    practiceStats.games = {};
    practiceStats.questions = {};
    quizServer.setPracticeCatalog(await catalog(SHORT));
  });

  /** Today's statistics for a quiz. */
  const counted = (quizId) => ({
    games: Object.values(practiceStats.games)[0]?.[quizId],
    questions: Object.values(practiceStats.questions)[0]?.[quizId]
  });

  /** Open a socket that buffers everything it receives; see server.test.js. */
  async function connect() {
    const ws = new WebSocket(`${originFor('ws', host, port)}/ws`);
    sockets.push(ws);
    ws.inbox = [];
    ws.waiters = [];
    ws.on('message', (data) => {
      ws.inbox.push(JSON.parse(data));
      for (const waiter of [...ws.waiters]) waiter();
    });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    return ws;
  }

  function waitFor(ws, type, timeoutMs = 3000) {
    const grab = () => {
      const index = ws.inbox.findIndex((m) => m.type === type);
      return index === -1 ? undefined : ws.inbox.splice(index, 1)[0];
    };
    const immediate = grab();
    if (immediate) return Promise.resolve(immediate);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        ws.waiters = ws.waiters.filter((w) => w !== check);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`timed out waiting for ${type}; buffered: ${JSON.stringify(ws.inbox.map((m) => m.type))}`));
      }, timeoutMs);
      const check = () => {
        const msg = grab();
        if (!msg) return;
        cleanup();
        resolve(msg);
      };
      ws.waiters.push(check);
    });
  }

  const send = (ws, msg) => ws.send(JSON.stringify(withProtocolVersion(msg)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function startPractice(quizId = 'two') {
    const ws = await connect();
    send(ws, { type: 'start_practice', quizId });
    const joined = await waitFor(ws, 'joined');
    const question = await waitFor(ws, 'question');
    return { ws, joined, question, room: quizServer.roomManager.getRoom(joined.roomId) };
  }

  it('lists the catalog over HTTP, without answers', async () => {
    const response = await fetch(`${originFor('http', host, port)}/api/practice`);
    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.deepStrictEqual(body.quizzes, [
      { id: 'two', category: 'Tests', title: 'Two Questions', description: 'Two of them', lecturer: [], lecture: [], unit: null, keywords: [], language: null, questionCount: 2 },
      { id: 'timed', category: null, title: 'Timed', description: null, lecturer: [], lecture: [], unit: null, keywords: [], language: null, questionCount: 1 }
    ]);
  });

  it('plays a whole game by itself: answer, verdict, countdown, next, final tally', async () => {
    const { ws, joined, question } = await startPractice();
    assert.strictEqual(joined.practice, true);
    assert.strictEqual(joined.practiceQuizId, 'two');
    assert.strictEqual(joined.quizTitle, 'Two Questions');
    assert.ok(joined.resumeToken);
    assert.strictEqual(question.questionIndex, 0);
    assert.strictEqual(question.totalQuestions, 2);
    assert.strictEqual(question.question.correctIndices, undefined);

    // Answering closes the question at once: the student is everybody.
    send(ws, { type: 'submit_answer', answer: [0, 2] });
    const first = await waitFor(ws, 'results');
    assert.strictEqual(first.practice, true);
    assert.strictEqual(first.waiting, true);
    assert.strictEqual(first.feedback.isCorrect, true);
    assert.ok(!('correctIndices' in first.feedback));
    assert.ok(first.advanceInMs > 0 && first.advanceInMs <= SHORT * 1000);

    const second = await waitFor(ws, 'question');
    assert.strictEqual(second.questionIndex, 1);

    send(ws, { type: 'submit_answer', answer: 100 });
    const last = await waitFor(ws, 'results');
    assert.strictEqual(last.waiting, false);
    assert.strictEqual(last.feedback.band, 25);
    assert.strictEqual(last.feedback.points, 50);
    assert.ok(!('correctAnswer' in last.feedback) && !('rank' in last.feedback));

    const ended = await waitFor(ws, 'game_ended');
    assert.deepStrictEqual(ended.summary, { score: 150, maxScore: 200, correct: 1, total: 2 });
  });

  it('moves on at the time limit when the student does not answer', async () => {
    const { ws } = await startPractice('timed');
    const results = await waitFor(ws, 'results');
    assert.strictEqual(results.feedback.answered, false);
    const ended = await waitFor(ws, 'game_ended');
    assert.strictEqual(ended.summary.score, 0);
  });

  it('logs a failure while moving a game on, and keeps the server running', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    t.mock.method(practiceStats, 'gameFinished', () => { throw new Error('statistics broke'); });
    const { ws } = await startPractice('timed');
    await waitFor(ws, 'results');
    for (let waited = 0; errors.mock.callCount() === 0 && waited < 3000; waited += 20) await sleep(20);
    assert.match(String(errors.mock.calls[0]?.arguments[0]), /^advancing practice game \S+ failed:/);
    // The next student is not affected.
    t.mock.restoreAll();
    const next = await startPractice('timed');
    assert.strictEqual(next.question.questionIndex, 0);
  });

  it('lets the student skip the rest of the countdown', async () => {
    quizServer.setPracticeCatalog(await catalog(LONG));
    const { ws } = await startPractice();
    send(ws, { type: 'submit_answer', answer: [1] });
    const results = await waitFor(ws, 'results');
    assert.ok(results.advanceInMs > (LONG - 5) * 1000);

    send(ws, { type: 'practice_next' });
    const next = await waitFor(ws, 'question', 1000);
    assert.strictEqual(next.questionIndex, 1);

    // Not from a question that is still open: Continue must never skip one.
    send(ws, { type: 'practice_next' });
    await sleep(100);
    assert.strictEqual(ws.inbox.length, 0, JSON.stringify(ws.inbox));
  });

  it('keeps the countdown a game started with when the catalog is reloaded', async () => {
    quizServer.setPracticeCatalog(await catalog(LONG));
    const { ws } = await startPractice();
    quizServer.setPracticeCatalog(await catalog(SHORT));
    send(ws, { type: 'submit_answer', answer: [1] });
    assert.ok((await waitFor(ws, 'results')).advanceInMs > (LONG - 5) * 1000);
  });

  it('waits on the results screen while the student is away, and resumes on rejoin', async () => {
    quizServer.setPracticeCatalog(await catalog(0.3));
    const { ws, joined, room } = await startPractice();
    send(ws, { type: 'submit_answer', answer: [0, 2] });
    await waitFor(ws, 'results');
    ws.terminate();

    // Well past the countdown: nothing moved, because nobody was watching.
    await sleep(600);
    assert.strictEqual(room.state, 'results');
    assert.strictEqual(room.currentQuestionIndex, 0);
    assert.strictEqual(room.advanceTimer, null);

    const back = await connect();
    send(back, { type: 'rejoin_room', roomId: joined.roomId, resumeToken: joined.resumeToken });
    const rejoined = await waitFor(back, 'rejoined');
    assert.strictEqual(rejoined.practice, true);
    assert.strictEqual(rejoined.practiceQuizId, 'two');
    const results = await waitFor(back, 'results');
    assert.ok(results.advanceInMs > 200, `countdown restarted, got ${results.advanceInMs}`);
    assert.strictEqual(results.totalQuestions, 2, 'enough for "Question 1 of 2" after a reload');
    assert.strictEqual((await waitFor(back, 'question')).questionIndex, 1);
  });

  it('is invisible to everybody but its student', async () => {
    const { joined } = await startPractice();
    const stranger = await connect();

    send(stranger, { type: 'room_status', roomId: joined.roomId });
    assert.strictEqual((await waitFor(stranger, 'error')).message, GENERIC_REJECTION);

    send(stranger, { type: 'join_room', roomId: joined.roomId, name: 'Eve Evans' });
    assert.strictEqual((await waitFor(stranger, 'error')).message, GENERIC_REJECTION);

    const presenter = await connect();
    for (const presenterToken of [undefined, null, '']) {
      send(presenter, { type: 'control_connect', roomId: joined.roomId, presenterToken });
      assert.strictEqual((await waitFor(presenter, 'error')).message, GENERIC_REJECTION);
    }
  });

  it('gives the student no presenter powers', async () => {
    const { ws, room } = await startPractice();
    send(ws, { type: 'next_question' });
    send(ws, { type: 'end_game' });
    await sleep(100);
    assert.strictEqual(room.state, 'question');
    assert.strictEqual(room.currentQuestionIndex, 0);
  });

  it('is one game per connection', async () => {
    const { ws } = await startPractice();
    send(ws, { type: 'start_practice', quizId: 'two' });
    assert.match((await waitFor(ws, 'error')).message, /already joined/);
    assert.strictEqual(quizServer.roomManager.practiceRoomCount, 1);
  });

  it('says so for a quiz that is not in the catalog', async () => {
    const ws = await connect();
    for (const quizId of ['nope', ['two'], undefined]) {
      send(ws, { type: 'start_practice', quizId });
      const error = await waitFor(ws, 'error');
      assert.strictEqual(error.code, 'practice_unavailable');
      assert.strictEqual(error.message, PRACTICE_UNAVAILABLE);
    }
    assert.strictEqual(ws.readyState, WebSocket.OPEN, 'not treated as a probe');
  });

  it('caps practice games per address without touching the lectures\' allowance', async () => {
    for (let i = 0; i < 3; i++) await startPractice();
    const fourth = await connect();
    send(fourth, { type: 'start_practice', quizId: 'two' });
    assert.match((await waitFor(fourth, 'error')).message, /Too many practice games/);

    // maxRoomsPerIp is 1 here, and three practice games did not use it up.
    const presenter = await connect();
    send(presenter, {
      type: 'create_room',
      presenterToken: 'p'.repeat(64),
      quiz: QUIZZES['two.json']
    });
    assert.ok(await waitFor(presenter, 'room_created'));
  });

  it('frees a finished game, and its quota, as soon as the student leaves', async () => {
    const { ws, joined } = await startPractice('timed');
    await waitFor(ws, 'game_ended');
    ws.close();
    await sleep(100);
    assert.strictEqual(quizServer.roomManager.getRoom(joined.roomId), undefined);
    const state = [...quizServer.ipState.values()][0];
    assert.strictEqual(state?.practiceGames ?? 0, 0);
  });

  it('counts a finished game, its score band and each question into the statistics', async () => {
    const { ws } = await startPractice();
    send(ws, { type: 'submit_answer', answer: [0, 2] });
    await waitFor(ws, 'question');
    send(ws, { type: 'submit_answer', answer: 100 });
    await waitFor(ws, 'game_ended');
    // Removed at once when its student leaves, but it was finished, not abandoned.
    ws.close();
    await sleep(100);

    const { games, questions } = counted('two');
    assert.deepStrictEqual(games, {
      title: 'Two Questions', started: 1, finished: 1, abandoned: 0, scoreBands: [0, 0, 0, 1]
    });
    assert.deepStrictEqual(questions, [
      { index: 0, text: 'Which?', shown: 1, answered: 1, correct: 1 },
      { index: 1, text: 'How many?', shown: 1, answered: 1, correct: 0 }
    ]);
  });

  it('counts a question nobody answered as shown, not answered', async () => {
    const { ws } = await startPractice('timed');
    await waitFor(ws, 'game_ended');
    const { games, questions } = counted('timed');
    assert.deepStrictEqual(questions, [{ index: 0, text: 'Quick!', shown: 1, answered: 0, correct: 0 }]);
    assert.deepStrictEqual(games.scoreBands, [1, 0, 0, 0]);
  });

  it('counts a game whose student never came back as abandoned', async () => {
    const { ws, joined } = await startPractice();
    ws.terminate();
    await sleep(100);
    // Long after the resume token has expired.
    quizServer.roomManager.sweep(Date.now() + 24 * 60 * 60 * 1000);
    assert.strictEqual(quizServer.roomManager.getRoom(joined.roomId), undefined);
    assert.deepStrictEqual(counted('two').games, {
      title: 'Two Questions', started: 1, finished: 0, abandoned: 1, scoreBands: [0, 0, 0, 0]
    });
  });

  it('never lists what the statistics are kept under', () => {
    const listed = JSON.stringify(quizServer.practiceCatalog.publicList());
    assert.ok(!listed.includes('questionLabels') && !listed.includes('Which?'));
  });
});
