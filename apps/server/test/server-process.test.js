/**
 * `node src/server.js` as a process: what it reads from the environment, what
 * it logs at startup, and how it answers signals (SIGHUP reloads the practice
 * catalog, SIGTERM flushes the practice statistics) -- and that an uncaught
 * exception does not end it.
 *
 * Everything else about the server is tested in-process through
 * createQuizServer(); this is the part that only runs when the file is the
 * entry point. server-process-hooks.js is preloaded to plant the exceptions
 * and to let the process exit cleanly, so that its coverage is recorded.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loopbackHost, originFor } from './loopback.js';

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, '../src/server.js');
const HOOKS = pathToFileURL(join(here, 'server-process-hooks.js')).href;
const host = loopbackHost();

/** A port nobody listens on right now. PORT=0 would mean the default, 3000. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, host, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Starts the server with `env` on top of a clean environment. */
function start(env) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(PORT|HOST|PRACTICE_|RENDER_|ALLOWED_ORIGINS|TRUST_PROXY|MAX_)/.test(name)));
  const child = spawn(process.execPath, ['--import', HOOKS, SERVER], {
    env: { ...inherited, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { child.output.stdout += chunk; });
  child.stderr.on('data', (chunk) => { child.output.stderr += chunk; });
  child.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  return child;
}

/** Resolves once `stream` has printed text matching `pattern` `times` times. */
async function printed(child, stream, pattern, { times = 1, timeoutMs = 10_000 } = {}) {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  const count = () => (child.output[stream].match(global) ?? []).length;
  for (let waited = 0; count() < times; waited += 20) {
    if (waited > timeoutMs || child.exitCode !== null) {
      throw new Error(`no ${pattern} on ${stream}:\n--- stdout\n${child.output.stdout}\n--- stderr\n${child.output.stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const QUIZ = {
  title: 'Process Quiz',
  questions: [{ type: 'estimation', text: 'How many?', correctAnswer: 42 }]
};

describe('The server process', () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'quizzy-process-'));
    writeFileSync(join(dir, 'quiz.json'), JSON.stringify(QUIZ));
    writeFileSync(join(dir, 'warned.json'), JSON.stringify({
      ...QUIZ, questions: [{ ...QUIZ.questions[0], text: '```cobol\nDISPLAY "HI".\n```' }]
    }));
    // Enough quizzes that a reload takes a moment: a second SIGHUP must find it running.
    writeFileSync(join(dir, 'practice.json'), JSON.stringify({
      quizzes: [
        ...['one', 'two', 'three', 'four'].map((id) => ({ id, file: 'quiz.json' })),
        { id: 'warned', file: 'warned.json' },
        { id: 'Not Valid', file: 'quiz.json' }
      ]
    }));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('as deployed: bound to one host, with practice catalog and statistics, signals and all', async () => {
    const port = await freePort();
    const child = start({
      PORT: String(port),
      HOST: host,
      PRACTICE_CATALOG: join(dir, 'practice.json'),
      PRACTICE_STATS_DIR: join(dir, 'stats')
    });
    try {
      // The last line of the startup log: each console.log may arrive in a chunk
      // of its own, and stderr is a pipe of its own, so wait for every line.
      await printed(child, 'stdout', /backend: bound to this host only/);
      await printed(child, 'stderr', /practice catalog: entry 6 \("Not Valid"\): id must be/);
      await printed(child, 'stderr', /practice catalog: entry 5 \("warned"\): .*cobol/);
      const { stdout } = child.output;
      assert.match(stdout, /^Quizzes are rendered in sandboxed child processes\.$/m);
      assert.match(stdout, /: 5 quiz\(zes\) available\.$/m);
      assert.match(stdout, /^Practice statistics are kept in .*stats\.$/m);
      assert.match(stdout, new RegExp(`listening on ${host.replace(/[.]/g, '\\.')}:${port}\n`));

      const practice = await (await fetch(`${originFor('http', host, port)}/api/practice`)).json();
      assert.strictEqual(practice.quizzes.length, 5);

      // An exception nobody catches is logged; the lectures go on.
      child.kill('SIGUSR2');
      await printed(child, 'stderr', /uncaught exception -- the server is staying up: Error: planted exception/);
      await printed(child, 'stderr', /unhandled promise rejection -- the server is staying up: Error: planted rejection/);
      assert.strictEqual((await fetch(`${originFor('http', host, port)}/api/config`)).status, 200);

      // SIGHUP reloads the catalog; a second one meanwhile does not race it.
      child.kill('SIGHUP');
      await printed(child, 'stdout', /SIGHUP: reloading the practice catalog\./);
      child.kill('SIGHUP');
      await printed(child, 'stdout', /SIGHUP: a reload of the practice catalog is already running\./);
      await printed(child, 'stdout', /: 5 quiz\(zes\) available\./, { times: 2 });

      // SIGTERM flushes the statistics and exits cleanly.
      child.kill('SIGTERM');
      assert.deepStrictEqual(await child.exited, { code: 0, signal: null });
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('follows a catalog that something else replaces, and keeps it when that breaks', async () => {
    const release = (name, content) => {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'quiz.json'), JSON.stringify(QUIZ));
      if (content) writeFileSync(join(dir, name, 'practice.json'), content);
      writeFileSync(join(dir, name, '.commit'), `${name}\n`);
      symlinkSync(name, join(dir, 'next'));
      renameSync(join(dir, 'next'), join(dir, 'current'));
    };
    const catalogOf = (...ids) => JSON.stringify({ quizzes: ids.map((id) => ({ id, file: 'quiz.json' })) });
    release('aaaaaaa', catalogOf('one'));

    const port = await freePort();
    const child = start({
      PORT: String(port),
      HOST: host,
      PRACTICE_CATALOG: join(dir, 'current', 'practice.json'),
      PRACTICE_UPDATE_LOG: join(dir, 'updates.log'),
      PRACTICE_CATALOG_WATCH_SECONDS: '0.05'
    });
    const served = async () => {
      const { version, quizzes } = await (await fetch(`${originFor('http', host, port)}/api/practice`)).json();
      return [version, ...quizzes.map(({ id }) => id)];
    };
    try {
      await printed(child, 'stdout', /backend: bound to this host only/);
      assert.match(child.output.stdout, /^Looking for a new practice catalog every 0\.05 s\.$/m);
      assert.deepStrictEqual(await served(), ['aaaaaaa', 'one']);

      release('bbbbbbb', catalogOf('one', 'two'));
      await printed(child, 'stdout', /: 2 quiz\(zes\) available\./);
      // The line is logged just before the swap.
      for (let tries = 0; tries < 100 && (await served())[0] === 'aaaaaaa'; tries++);
      assert.deepStrictEqual(await served(), ['bbbbbbb', 'one', 'two']);

      release('ccccccc', '{ not json');
      await printed(child, 'stderr', /keeping the one in service/);
      release('ddddddd', null);
      await printed(child, 'stderr', /keeping the one in service/, { times: 2 });
      assert.deepStrictEqual(await served(), ['bbbbbbb', 'one', 'two']);

      release('eeeeeee', catalogOf());
      await printed(child, 'stderr', /keeping the one in service/, { times: 3 });
      release('fffffff', JSON.stringify({ quizzes: [{ id: 'partial', file: 'quiz.json' }], include: ['missing.json'] }));
      await printed(child, 'stderr', /keeping the one in service/, { times: 4 });
      assert.deepStrictEqual(await served(), ['bbbbbbb', 'one', 'two']);

      // Each change was looked at once, not on every tick since.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.strictEqual(child.output.stdout.match(/has changed: reloading it/g).length, 5);
      const events = readFileSync(join(dir, 'updates.log'), 'utf8').trim().split('\n').map(JSON.parse);
      assert.deepEqual(events.map(e => e.outcome), ['startup', 'activated', 'kept', 'kept', 'kept', 'kept']);
      const last = events.at(-1);
      assert.deepEqual([last.candidate, last.active, last.quizzes, last.errors], ['fffffff', 'bbbbbbb', 2, 1]);
      child.kill('SIGTERM');
      assert.deepStrictEqual(await child.exited, { code: 0, signal: null });
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('tries a catalog again that it could not render, until it can', async () => {
    const home = mkdtempSync(join(tmpdir(), 'quizzy-retry-'));
    const socketPath = join(home, 'render.sock');
    // The render service: one worker per connection, or, while `away`, none.
    let away = false;
    const service = createServer({ allowHalfOpen: true }, (connection) => {
      if (away) { connection.destroy(); return; }
      const worker = spawn(process.execPath, [join(here, '../src/render-worker.js')], { stdio: [connection, connection, 'inherit'] });
      worker.on('exit', () => connection.destroy());
    });
    await new Promise((resolve) => service.listen(socketPath, resolve));
    const release = (name, ...ids) => {
      mkdirSync(join(home, name));
      writeFileSync(join(home, name, 'quiz.json'), JSON.stringify(QUIZ));
      writeFileSync(join(home, name, 'practice.json'), JSON.stringify({ quizzes: ids.map((id) => ({ id, file: 'quiz.json' })) }));
      writeFileSync(join(home, name, '.commit'), `${name}\n`);
      symlinkSync(name, join(home, 'next'));
      renameSync(join(home, 'next'), join(home, 'current'));
    };
    release('aaaaaaa', 'one');
    const port = await freePort();
    const child = start({
      PORT: String(port),
      HOST: host,
      RENDER_SOCKET: socketPath,
      PRACTICE_CATALOG: join(home, 'current', 'practice.json'),
      PRACTICE_CATALOG_WATCH_SECONDS: '0.05'
    });
    const version = async () => (await (await fetch(`${originFor('http', host, port)}/api/practice`)).json()).version;
    const retrying = /Not every practice quiz could be rendered: reloading the catalog\./;
    try {
      await printed(child, 'stdout', /backend: bound to this host only/);
      away = true;
      release('bbbbbbb', 'one', 'two');
      await printed(child, 'stderr', /keeping the one in service/);
      await printed(child, 'stdout', retrying, { times: 2 });
      assert.strictEqual(await version(), 'aaaaaaa');

      away = false;
      await printed(child, 'stdout', /: 2 quiz\(zes\) available\./);
      for (let tries = 0; tries < 100 && await version() === 'aaaaaaa'; tries++);
      assert.strictEqual(await version(), 'bbbbbbb');

      // Once it is in service, there is nothing left to try.
      const tries = () => child.output.stdout.match(new RegExp(retrying, 'g')).length;
      const tried = tries();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.strictEqual(tries(), tried);

      // Nor if an entry is wrong as well: only another version can help then.
      away = true;
      release('ccccccc', 'one', 'Not an id');
      await printed(child, 'stderr', /"Not an id"\): id must be[^]*keeping the one in service/);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.strictEqual(tries(), tried);
      assert.strictEqual(await version(), 'bbbbbbb');

      child.kill('SIGTERM');
      assert.deepStrictEqual(await child.exited, { code: 0, signal: null });
    } finally {
      child.kill('SIGKILL');
      await child.exited;
      await new Promise((resolve) => service.close(resolve));
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('as started by `pnpm dev`: every interface, no catalog, no statistics, a render service', async () => {
    const port = await freePort();
    const child = start({
      PORT: String(port),
      PRACTICE_CATALOG: join(dir, 'missing.json'),
      RENDER_SOCKET: join(dir, 'render.sock')
    });
    try {
      await printed(child, 'stdout', /Caddy \(or another reverse proxy\) should be the public entry point\./);
      const { stdout } = child.output;
      assert.match(stdout, /^Quizzes are rendered by the worker service at .*render\.sock\.$/m);
      assert.match(stdout, /^No practice catalog at .*missing\.json; practice mode is off\.$/m);
      assert.match(stdout, /^Practice statistics are off \(PRACTICE_STATS_DIR is not set\)\.$/m);
      assert.match(stdout, new RegExp(`listening on port ${port}\n`));
      child.kill('SIGTERM');
      assert.deepStrictEqual(await child.exited, { code: 0, signal: null });
    } finally {
      child.kill('SIGKILL');
    }
  });
});
