/**
 * The server's limits and failure paths, each against a server of its own
 * configured to reach it: rate windows that expire, a full socket allowance, an
 * oversized frame, a render that fails, a room manager at capacity, a client
 * that stops answering pings, a sweep that fails. server.test.js covers the
 * ordinary message flow.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { WebSocket } from 'ws';
import { createQuizServer } from '../src/server.js';
import { RoomManager } from '../src/rooms.js';
import { prepareQuiz } from '../src/quiz-pipeline.js';
import { PROTOCOL_VERSION } from '../../ld-quiz/src/protocol.js';
import { loopbackHost, originFor } from './loopback.js';

const host = loopbackHost();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const QUIZ = {
  title: 'Edges',
  secret: 'high-entropy-secret',
  questions: [{ type: 'estimation', text: 'How many?', correctAnswer: 42 }]
};
const TOKEN = createHash('sha256').update(`edge\u0000${JSON.stringify(QUIZ)}`).digest('hex');
const createRoom = (extra = {}) =>
  ({ type: 'create_room', protocolVersion: PROTOCOL_VERSION, presenterToken: TOKEN, quiz: QUIZ, ...extra });
const joinUnknownRoom =
  { type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomId: 'ZZZZZZ', name: 'Alice Adams' };

/** Runs `test` against a fresh server; closes it, and every socket, afterwards. */
async function withServer(options, test) {
  const server = createQuizServer({ heartbeatIntervalMs: 60_000, prepareQuiz, ...options });
  const port = await server.listen(0, host);
  const sockets = [];
  const connect = async (wsOptions) => {
    const ws = new WebSocket(`${originFor('ws', host, port)}/ws`, wsOptions);
    sockets.push(ws);
    ws.inbox = [];
    ws.on('message', (data) => ws.inbox.push(JSON.parse(data)));
    ws.closed = new Promise((resolve) => ws.once('close', (code) => resolve(code)));
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    return ws;
  };
  try {
    await test({ server, port, connect });
  } finally {
    for (const ws of sockets) ws.terminate();
    await server.close();
  }
}

/** Waits until `ws` has received `count` messages, and returns them. */
async function received(ws, count, timeoutMs = 3000) {
  for (let waited = 0; ws.inbox.length < count; waited += 10) {
    if (waited > timeoutMs) throw new Error(`expected ${count} messages, got ${JSON.stringify(ws.inbox)}`);
    await sleep(10);
  }
  return ws.inbox;
}

describe('Server limits and failure paths', () => {
  it('allows credentials for an origin on the list, and no other', async () => {
    await withServer({ allowedOrigins: ['https://slides.example'] }, async ({ port }) => {
      const config = (origin) => fetch(`${originFor('http', host, port)}/api/config`, { headers: { Origin: origin } });
      const listed = await config('https://slides.example');
      assert.strictEqual(listed.headers.get('access-control-allow-origin'), 'https://slides.example');
      assert.strictEqual(listed.headers.get('access-control-allow-credentials'), 'true');
      const other = await config('https://elsewhere.example');
      assert.strictEqual(other.headers.get('access-control-allow-origin'), null);
    });
  });

  it('counts messages per window, and starts afresh in the next one', async () => {
    await withServer({ limits: { maxMessagesPerWindow: 2, messageWindowMs: 150 } }, async ({ connect }) => {
      const ws = await connect();
      ws.send('not json');
      ws.send('not json');
      await received(ws, 2);
      await sleep(200);
      ws.send('not json');
      ws.send('not json');
      const replies = await received(ws, 4);
      assert.ok(replies.every((m) => m.code !== 'too_many_messages'), JSON.stringify(replies));
      assert.strictEqual(ws.readyState, WebSocket.OPEN);
    });
  });

  it('counts failed attempts per window, and starts afresh in the next one', async () => {
    await withServer({ limits: { maxFailedAttemptsPerWindow: 1, failedAttemptWindowMs: 150 } }, async ({ connect }) => {
      const ws = await connect();
      ws.send(JSON.stringify(joinUnknownRoom));
      await received(ws, 1);
      await sleep(200);
      ws.send(JSON.stringify(joinUnknownRoom));
      const replies = await received(ws, 2);
      assert.deepStrictEqual(replies.map((m) => m.code), ['session_unavailable', 'session_unavailable']);
      assert.strictEqual(ws.readyState, WebSocket.OPEN);
    });
  });

  it('turns away a connection beyond the allowance per address', async () => {
    await withServer({ limits: { maxSocketsPerIp: 1 } }, async ({ connect }) => {
      const first = await connect();
      const second = await connect();
      assert.strictEqual((await received(second, 1))[0].code, 'too_many_connections');
      await second.closed;
      assert.strictEqual(first.readyState, WebSocket.OPEN);
    });
  });

  it('closes a socket that sends a frame over the 1 MB limit, with a warning in the log', async (t) => {
    const warnings = t.mock.method(console, 'warn', () => {});
    await withServer({}, async ({ connect }) => {
      const ws = await connect();
      ws.send('x'.repeat(1024 * 1024 + 1));
      assert.strictEqual(await ws.closed, 1009); // "message too big"
      const warned = () => warnings.mock.calls.some((c) => c.arguments[0] === 'WebSocket payload too large');
      for (let waited = 0; !warned() && waited < 1000; waited += 10) await sleep(10);
      assert.ok(warned());
    });
  });

  it('logs any other protocol error, and ws closes the socket', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    await withServer({}, async ({ connect }) => {
      const ws = await connect();
      ws.send(Buffer.from([0xff, 0xfe]), { binary: false }); // a text frame that is not UTF-8
      assert.strictEqual(await ws.closed, 1007); // "invalid frame payload data"
      const logged = () => errors.mock.calls.find((c) => c.arguments[0] === 'WebSocket error:');
      for (let waited = 0; !logged() && waited < 1000; waited += 10) await sleep(10);
      assert.strictEqual(logged().arguments[1].code, 'WS_ERR_INVALID_UTF8');
    });
  });

  it('answers a render that fails with a generic error, and frees the room slot', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const failing = async () => { throw new Error('worker vanished'); };
    await withServer({ prepareQuiz: failing, limits: { maxRoomsPerIp: 1 } }, async ({ connect }) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const ws = await connect();
        ws.send(JSON.stringify(createRoom()));
        assert.strictEqual((await received(ws, 1))[0].code, 'invalid_message');
      }
      assert.match(String(errors.mock.calls[0].arguments[0]), /^create_room failed:/);
    });
  });

  it('says the server is at capacity when the room manager has no room left', async (t) => {
    const roomManager = new RoomManager();
    t.mock.method(roomManager, 'openRoom', () => { throw new Error('Server at capacity'); });
    await withServer({ roomManager, limits: { maxRoomsPerIp: 1 } }, async ({ connect }) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const ws = await connect();
        ws.send(JSON.stringify(createRoom()));
        assert.strictEqual((await received(ws, 1))[0].code, 'server_at_capacity');
      }
    });
  });

  it('hands over a room another render of the same quiz opened meanwhile', async () => {
    const roomManager = new RoomManager();
    const racing = async (quiz) => {
      const prepared = prepareQuiz(quiz);
      roomManager.openRoom(TOKEN, prepared.quiz); // the other render, finishing first
      return prepared;
    };
    await withServer({ roomManager, prepareQuiz: racing, limits: { maxRoomsPerIp: 1 } }, async ({ connect }) => {
      const ws = await connect();
      ws.send(JSON.stringify(createRoom()));
      const [reply] = await received(ws, 1);
      assert.strictEqual(reply.type, 'room_created');
      assert.strictEqual(roomManager.rooms.size, 1);
      assert.strictEqual(roomManager.getRoom(reply.roomId).creatorKey, undefined);
      // That room counts against its creator, so this one gave its slot back.
      const again = await connect();
      again.send(JSON.stringify(createRoom()));
      assert.strictEqual((await received(again, 1))[0].type, 'room_created');
    });
  });

  it('keeps the presenter name, cleaned up, as the session name for the export', async () => {
    await withServer({}, async ({ server, connect }) => {
      const ws = await connect();
      ws.send(JSON.stringify(createRoom({ presenterName: '  Lecture\u0007  7​ ' })));
      const [reply] = await received(ws, 1);
      assert.strictEqual(server.roomManager.getRoom(reply.roomId).sessionName, 'Lecture 7');
    });
  });

  it('drops a client that stops answering pings', async () => {
    await withServer({ heartbeatIntervalMs: 50 }, async ({ connect }) => {
      const answering = await connect();
      const silent = await connect({ autoPong: false });
      assert.strictEqual(await silent.closed, 1006); // terminated, not closed politely
      assert.strictEqual(answering.readyState, WebSocket.OPEN);
    });
  });

  it('logs what the sweep removed, and survives a sweep that throws', async (t) => {
    const logs = t.mock.method(console, 'log', () => {});
    const errors = t.mock.method(console, 'error', () => {});
    const roomManager = new RoomManager();
    let sweeps = 0;
    t.mock.method(roomManager, 'sweep', () => {
      sweeps++;
      if (sweeps === 1) return ['ROOM01', 'ROOM02'];
      if (sweeps === 2) throw new Error('half-updated room');
      return [];
    });
    await withServer({ roomManager, sweepIntervalMs: 20 }, async () => {
      for (let waited = 0; sweeps < 3 && waited < 2000; waited += 10) await sleep(10);
    });
    assert.ok(logs.mock.calls.some((c) => c.arguments[0] === 'Swept 2 expired room(s): ROOM01, ROOM02'));
    assert.ok(errors.mock.calls.some((c) => c.arguments[0] === 'sweep failed:'));
  });
});
