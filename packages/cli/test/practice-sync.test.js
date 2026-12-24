/**
 * The helper that keeps a server's practice quizzes up to date with a git
 * repository: against real repositories on this disk, with the real git.
 */
import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync,
  renameSync, utimesSync, writeFileSync
} from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPracticeRepository } from '../src/practice-repository.js';
import { createRefreshServer, createSchedule, listenOptions } from '../src/practice-sync.js';

const here = dirname(fileURLToPath(import.meta.url));
const TOOL = join(here, '../src/practice-sync.js');
const LOCAL_TOOL = join(here, 'practice-sync-process.js');
const SERVER = join(here, '../../../apps/server/src/server.js');
const QUIZ = JSON.stringify({ title: 'Legs', questions: [{ type: 'estimation', text: 'Legs of a spider?', correctAnswer: 8 }] });
const catalogOf = (...ids) => JSON.stringify({ quizzes: ids.map((id) => ({ id, file: 'animals/legs.json' })) });

let root;
let upstream;
let directory;

const git = (...args) => execFileSync('git', [
  '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args
], { cwd: upstream, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (name, content) => {
  mkdirSync(dirname(join(upstream, name)), { recursive: true });
  writeFileSync(join(upstream, name), content);
};
/** Commits everything there is; the commit's id. */
const commit = () => {
  git('add', '--all');
  git('commit', '--quiet', '--message', 'x');
  return git('rev-parse', 'HEAD');
};
const follow = (options = {}) => createPracticeRepository({
  repository: pathToFileURL(upstream).href, directory, allowFile: true, ...options
});
const inUse = (name) => readFileSync(join(directory, 'current', name), 'utf8');
/**
 * Commits a quiz with a `secret`, which is refused, and puts it among the
 * releases as a helper would have done that did not know this rule yet.
 */
function publishedByAnOlderHelper() {
  const quiz = JSON.stringify({ ...JSON.parse(QUIZ), secret: 'unused' });
  write('animals/legs.json', quiz);
  const id = commit();
  const release = join(directory, 'releases', id);
  mkdirSync(join(release, 'animals'), { recursive: true });
  writeFileSync(join(release, 'practice.json'), catalogOf('one'));
  writeFileSync(join(release, 'animals/legs.json'), quiz);
  writeFileSync(join(release, '.commit'), `${id}\n`);
  return id;
}

function setUp() {
  root = mkdtempSync(join(tmpdir(), 'quizzy-sync-'));
  upstream = join(root, 'upstream');
  directory = join(root, 'kept');
  mkdirSync(upstream);
  mkdirSync(directory);
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'uploadpack.allowFilter', 'true');
  write('practice.json', catalogOf('one'));
  write('animals/legs.json', QUIZ);
  write('README.md', 'Not copied.');
  write('.github/x.json', 'Not copied.');
}
// With retries: the git of a helper that was killed may still be writing.
const tearDown = () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

describe('Following a practice repository', () => {
  beforeEach(setUp);
  afterEach(tearDown);

  it('copies the quizzes of a new commit, readable for everybody, and notes the commit', async () => {
    const first = commit();
    const { update } = follow();
    assert.strictEqual(await update(), first);
    assert.strictEqual(readlinkSync(join(directory, 'current')), `releases/${first}`);
    assert.strictEqual(inUse('practice.json'), catalogOf('one'));
    assert.strictEqual(inUse('.commit'), `${first}\n`);
    assert.deepStrictEqual(readdirSync(join(directory, 'current')).sort(), ['.commit', 'animals', 'practice.json']);
    assert.strictEqual(statSync(join(directory, 'current')).mode & 0o777, 0o755);
    assert.strictEqual(statSync(join(directory, 'current/animals')).mode & 0o777, 0o755);
    assert.strictEqual(statSync(join(directory, 'current/animals/legs.json')).mode & 0o777, 0o644);
    assert.deepStrictEqual(readdirSync(directory).sort(), ['current', 'releases'], 'nothing left over');

    assert.strictEqual(await update(), null, 'nothing new');
    write('practice.json', catalogOf('one', 'two'));
    const second = commit();
    assert.strictEqual(await update(), second);
    assert.strictEqual(inUse('practice.json'), catalogOf('one', 'two'));
  });

  it('keeps three versions, and clears up after an interrupted download', async () => {
    const { update } = follow();
    const commits = [];
    for (let i = 0; i < 5; i++) {
      write('practice.json', catalogOf(`q${i}`));
      commits.push(commit());
      await update();
      utimesSync(join(directory, 'releases', commits[i]), 1000 + i, 1000 + i);
    }
    mkdirSync(join(directory, '.work-old'));
    write('practice.json', catalogOf('last'));
    commits.push(commit());
    await update();
    assert.deepStrictEqual(readdirSync(join(directory, 'releases')).sort(), commits.slice(-3).sort());
    assert.ok(!existsSync(join(directory, '.work-old')));
  });

  it('follows another branch, or stays at a commit, without downloading one it has', async () => {
    const first = commit();
    await follow().update();
    git('switch', '--quiet', '--create', 'next/term');
    write('practice.json', catalogOf('next'));
    const next = commit();
    assert.strictEqual(await follow({ ref: 'next/term' }).update(), next);

    const pinned = follow({ ref: first });
    rmSync(upstream, { recursive: true });
    assert.strictEqual(await pinned.update(), first);
    assert.strictEqual(await pinned.update(), null);
    assert.strictEqual(inUse('practice.json'), catalogOf('one'));
  });

  it('checks a version it has before going back to it', async () => {
    const old = publishedByAnOlderHelper();
    write('animals/legs.json', QUIZ);
    const good = commit();
    await follow().update();
    write('practice.json', catalogOf('one', 'two'));
    const newer = commit();
    await follow().update();
    rmSync(upstream, { recursive: true });

    const { update, status } = follow({ ref: old });
    await assert.rejects(update(), /^Error: commit [0-9a-f]{40} cannot be used:\n.*Remove "secret"/);
    assert.strictEqual(readlinkSync(join(directory, 'current')), `releases/${newer}`);
    assert.deepStrictEqual(status(), { candidate: old, current: newer, refused: true });
    assert.strictEqual(await update(), null, 'not checked again');
    assert.strictEqual(await follow({ ref: good }).update(), good, 'without the network');
  });

  it('checks the version in use once when it starts, and leaves it in use', async (t) => {
    const old = publishedByAnOlderHelper();
    symlinkSync(`releases/${old}`, join(directory, 'current'));
    assert.strictEqual(await follow({ checkCurrent: false }).update(), null);

    const { update, status } = follow();
    await assert.rejects(update(), /is in use, but this version of Quizzy would not publish it:\n.*Remove "secret"/);
    assert.deepStrictEqual(status(), { candidate: old, current: old, refused: true });
    assert.strictEqual(await update(), null, 'said once');

    write('animals/legs.json', QUIZ);
    const good = commit();
    assert.strictEqual(await update(), good);

    // Nothing is wrong with it, but the renderer is not there yet.
    t.mock.method(console, 'warn', () => {});
    const restarted = follow({ retryMs: 0 });
    const before = process.env.RENDER_SOCKET;
    try {
      process.env.RENDER_SOCKET = join(root, 'nobody-listens.sock');
      await assert.rejects(restarted.update(), /is in use, but cannot be checked for now:\n/);
    } finally {
      if (before === undefined) delete process.env.RENDER_SOCKET;
      else process.env.RENDER_SOCKET = before;
    }
    assert.strictEqual(await restarted.update(), null);
    assert.deepStrictEqual(restarted.status(), { candidate: good, current: good, refused: false });
  });

  it('refuses a version with a link, a submodule, an executable or an oversized file, once', async () => {
    const good = commit();
    const { update } = follow();
    await update();

    symlinkSync('/etc/passwd', join(upstream, 'animals/link.json'));
    write('animals/run.json', QUIZ);
    chmodSync(join(upstream, 'animals/run.json'), 0o755);
    write('animals/huge.json', 'x'.repeat(1024 * 1024 + 1));
    git('add', 'animals');
    git('update-index', '--add', '--cacheinfo', `160000,${good},animals/module.json`);
    git('commit', '--quiet', '--message', 'x');
    await assert.rejects(update(), (err) => {
      assert.match(err.message, /^commit [0-9a-f]{40} cannot be used:/);
      for (const reason of [/link\.json": is a symbolic link/, /run\.json": is marked as executable/,
        /huge\.json": larger than 1 MB/, /module\.json": is a git submodule/]) assert.match(err.message, reason);
      return true;
    });
    assert.strictEqual(readlinkSync(join(directory, 'current')), `releases/${good}`);
    assert.deepStrictEqual(readdirSync(join(directory, 'releases')), [good]);
    assert.strictEqual(await update(), null, 'not tried again');

    git('rm', '--quiet', '--cached', 'animals/module.json');
    for (const name of ['link', 'run', 'huge']) rmSync(join(upstream, `animals/${name}.json`));
    assert.strictEqual(await update(), null);
    const fixed = commit();
    assert.strictEqual(await update(), fixed, 'a later version is');
  });

  it('refuses a server that sends oversized files all the same', async () => {
    git('config', 'uploadpack.allowFilter', 'false');
    write('animals/huge.json', 'x'.repeat(1024 * 1024 + 1));
    commit();
    await assert.rejects(follow().update(), /huge\.json": larger than 1 MB/);
  });

  it('keeps the previous release on disk across empty and incomplete publications', async () => {
    const good = commit();
    const { update } = follow();
    await update();
    write('animals/legs.json', JSON.stringify({ ...JSON.parse(QUIZ), secret: 'unused' }));
    commit();
    await assert.rejects(update(), /Remove "secret"/);
    write('animals/legs.json', QUIZ);
    write('practice.json', catalogOf());
    commit();
    await assert.rejects(update(), /empty practice catalog/);
    write('practice.json', JSON.stringify({ include: ['missing.json'] }));
    commit();
    await assert.rejects(update(), /cannot read missing.json/);
    assert.equal(inUse('.commit').trim(), good);
  });

  it('checks a version with a broken quiz once, and names every problem', async () => {
    write('practice.json', catalogOf('one', 'one'));
    write('unlisted.json', '{}');
    commit();
    const { update, status } = follow();
    await assert.rejects(update(), (err) => {
      assert.match(err.message, /^commit [0-9a-f]{40} cannot be used:\n/);
      assert.match(err.message, /id is already used/);
      assert.match(err.message, /unlisted\.json: no catalog lists this file/);
      return true;
    });
    assert.strictEqual(status().refused, true);
    assert.strictEqual(await update(), null, 'not downloaded and rendered again');

    write('practice.json', catalogOf(...Array(30).fill('one')));
    commit();
    await assert.rejects(update(), (err) => err.message.split('\n').length === 1 + 20 + 1 && /\.\.\. and 10 more$/.test(err.message));
  });

  it('checks a version again, after a growing pause, if only the renderer failed', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const id = commit();
    const { update, status } = follow();
    const before = process.env.RENDER_SOCKET;
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const MINUTE = 60_000;
    try {
      process.env.RENDER_SOCKET = join(root, 'nobody-listens.sock');
      await assert.rejects(update(), /cannot be used for now:\n[^]*could not be prepared/);
      assert.strictEqual(status().refused, true);
      t.mock.timers.tick(9 * MINUTE);
      assert.strictEqual(await update(), null, 'too early');
      t.mock.timers.tick(MINUTE);
      await assert.rejects(update(), /for now/);
      t.mock.timers.tick(19 * MINUTE);
      assert.strictEqual(await update(), null, 'the pause has doubled');
      delete process.env.RENDER_SOCKET;
      t.mock.timers.tick(MINUTE);
      assert.strictEqual(await update(), id);
      assert.strictEqual(status().refused, false);
    } finally {
      if (before === undefined) delete process.env.RENDER_SOCKET;
      else process.env.RENDER_SOCKET = before;
    }
  });

  it('waits for a corrected version if the renderer was not all that failed', async (t) => {
    t.mock.method(console, 'warn', () => {});
    write('practice.json', catalogOf('one', 'Not an id'));
    commit();
    const { update } = follow();
    const before = process.env.RENDER_SOCKET;
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
      process.env.RENDER_SOCKET = join(root, 'nobody-listens.sock');
      await assert.rejects(update(), (err) => {
        assert.match(err.message, /^commit [0-9a-f]{40} cannot be used:\n/);
        assert.match(err.message, /could not be prepared/);
        assert.match(err.message, /id must be/);
        return true;
      });
      delete process.env.RENDER_SOCKET;
      t.mock.timers.tick(48 * 60 * 60_000);
      assert.strictEqual(await update(), null, 'not tried again');
      write('practice.json', catalogOf('one', 'two'));
      const corrected = commit();
      assert.strictEqual(await update(), corrected);
    } finally {
      if (before === undefined) delete process.env.RENDER_SOCKET;
      else process.env.RENDER_SOCKET = before;
    }
  });

  it('refuses a version whose main catalog is missing or no JSON', async () => {
    const { update } = follow();
    write('practice.json', '{ "quizzes": [');
    commit();
    await assert.rejects(update(), /practice\.json is not valid JSON/);
    rmSync(join(upstream, 'practice.json'));
    commit();
    await assert.rejects(update(), /there is no practice\.json/);
    assert.ok(!existsSync(join(directory, 'current')));
  });

  it('says why it cannot read the repository, and works again once it can', async () => {
    commit();
    await assert.rejects(follow({ ref: 'gone' }).update(), /the repository has no branch "gone"/);
    const { update } = follow();
    renameSync(upstream, `${upstream}-moved`);
    await assert.rejects(update(), /^Error: git ls-remote failed: fatal: /);
    renameSync(`${upstream}-moved`, upstream);
    assert.ok(await update());
  });

  it('reports a git that cannot be started', async () => {
    const { update } = follow({ directory: join(root, 'nowhere') });
    await assert.rejects(update(), /git ls-remote failed: .*ENOENT/);
  });

  it('only takes public https addresses, and refs that are one', () => {
    for (const repository of ['http://example.org/a.git', 'git@example.org:a.git', 'ext::sh -c id', '--upload-pack=id', '/a']) {
      assert.throws(() => follow({ repository }), /must be an https:\/\/ address/, repository);
    }
    assert.throws(() => follow({ allowFile: false }), /must be an https:\/\/ address/);
    assert.throws(() => follow({ repository: 'https://me:token@example.org/a.git' }), /must not contain a user name or password/);
    for (const ref of ['--upload-pack=id', 'a..b', 'a b', '']) assert.throws(() => follow({ ref }), /not the name of a branch/);
  });
});

describe('When the helper looks', () => {
  const MIN = 60_000;
  const INTERVAL = 600_000;
  let times;
  let finish;

  /** A schedule on a mocked clock; `times` collects when it checked. */
  function schedule(t, { hold = false } = {}) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    times = [];
    const made = createSchedule({
      intervalMs: INTERVAL,
      minMs: MIN,
      check: () => {
        times.push(Date.now());
        return hold ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve();
      }
    });
    made.start();
    return made;
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const pass = async (t, ms) => { t.mock.timers.tick(ms); await settle(); };

  it('at once, and then at every interval', async (t) => {
    schedule(t);
    await pass(t, 0);
    await pass(t, INTERVAL - 1);
    assert.deepStrictEqual(times, [0]);
    await pass(t, 1);
    await pass(t, INTERVAL);
    assert.deepStrictEqual(times, [0, INTERVAL, 2 * INTERVAL]);
  });

  it('on request, but at most once a minute, however many there are', async (t) => {
    const { request: ask } = schedule(t);
    await pass(t, 0);
    await pass(t, 10_000);
    for (let i = 0; i < 1000; i++) ask();
    await pass(t, MIN - 10_001);
    assert.deepStrictEqual(times, [0], 'too early');
    await pass(t, 1);
    assert.deepStrictEqual(times, [0, MIN], 'but not forgotten');
    await pass(t, 2 * MIN);
    ask();
    await pass(t, 0);
    assert.deepStrictEqual(times, [0, MIN, 3 * MIN], 'at once after a quiet minute');
    await pass(t, INTERVAL);
    assert.strictEqual(times.length, 4, 'and the interval counts from there');
  });

  it('again after a request that came while it was looking', async (t) => {
    const { request: ask } = schedule(t, { hold: true });
    await pass(t, 0);
    ask();
    await pass(t, 5 * MIN);
    assert.deepStrictEqual(times, [0], 'never two at a time');
    finish();
    await settle();
    await pass(t, 0);
    assert.deepStrictEqual(times, [0, 5 * MIN]);
  });
});

describe('Where the helper listens', () => {
  it('takes the socket of systemd, a path, an address, or nothing', () => {
    assert.strictEqual(listenOptions({}), null);
    assert.deepStrictEqual(listenOptions({ PRACTICE_SYNC_LISTEN: '/run/x.sock' }), { path: '/run/x.sock' });
    assert.deepStrictEqual(listenOptions({ PRACTICE_SYNC_LISTEN: 'localhost:3001' }), { host: 'localhost', port: 3001 });
    assert.deepStrictEqual(listenOptions({ PRACTICE_SYNC_LISTEN: '[::1]:3001' }), { host: '::1', port: 3001 });
    assert.throws(() => listenOptions({ PRACTICE_SYNC_LISTEN: '3001' }), /must be a \/path or host:port/);
    const passed = { LISTEN_FDS: '1', LISTEN_PID: '42', PRACTICE_SYNC_LISTEN: '/run/x.sock' };
    assert.deepStrictEqual(listenOptions(passed, 42), { fd: 3 });
    assert.deepStrictEqual(listenOptions(passed, 43), { path: '/run/x.sock' }, 'meant for another process');
  });
});

/** Sends a request to a unix socket; the status and the Allow header. */
const send = (socketPath, method, path, body) => new Promise((resolve, reject) => {
  const req = request({ socketPath, method, path, agent: false }, (res) => {
    res.resume().on('end', () => resolve([res.statusCode, res.headers.allow]));
  });
  req.on('error', reject).end(body);
});

describe('The refresh address', () => {
  it('takes a POST with any body, and nothing else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'quizzy-refresh-'));
    let count = 0;
    const server = createRefreshServer(() => { count++; });
    const socket = join(dir, 's.sock');
    await new Promise((resolve) => server.listen(socket, resolve));
    try {
      assert.deepStrictEqual(await send(socket, 'POST', '/api/practice/refresh'), [202, undefined]);
      assert.deepStrictEqual(await send(socket, 'POST', '/api/practice/refresh?x=1', 'y'.repeat(500_000)), [202, undefined]);
      assert.deepStrictEqual(await send(socket, 'GET', '/api/practice/refresh'), [405, 'POST']);
      assert.deepStrictEqual(await send(socket, 'POST', '/api/practice'), [404, undefined]);
      assert.strictEqual(count, 2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true });
    }
  });
});

describe('practice-sync', () => {
  const children = [];
  let clean;
  before(() => {
    clean = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !/^(PORT|HOST|PRACTICE_|RENDER_|LISTEN_|STATE_DIRECTORY)/.test(name)));
  });
  beforeEach(setUp);
  afterEach(async () => {
    for (const child of children.splice(0)) {
      child.kill('SIGKILL');
      await child.exited;
    }
    tearDown();
  });

  const environment = (env) => ({
    ...clean, PRACTICE_REPO: pathToFileURL(upstream).href, PRACTICE_SYNC_DIR: directory, ...env
  });
  const once = (tool, args, env) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [tool, ...args], { env, encoding: 'utf8' });
    return { status, stdout, stderr };
  };
  function start(command, args, env, stdio = ['ignore', 'pipe', 'pipe']) {
    const child = spawn(command, args, { env, stdio });
    children.push(child);
    child.output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { child.output += chunk; });
    child.exited = new Promise((resolve) => child.once('exit', resolve));
    return child;
  }
  async function until(condition, what) {
    for (let waited = 0; !(await condition()); waited += 20) {
      if (waited > 10_000) assert.fail(typeof what === 'function' ? what() : what);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const printed = (child, pattern) => until(() => pattern.test(child.output), () => `no ${pattern} in:\n${child.output}`);

  it('logs publication, no change and failure, and tolerates a broken log path', () => {
    const id = commit();
    const log = join(root, 'updates.log');
    const env = environment({ PRACTICE_UPDATE_LOG: log });
    const run = () => once(LOCAL_TOOL, ['--once'], env);
    assert.equal(run().status, 0);
    assert.equal(run().status, 0);
    write('practice.json', catalogOf());
    const bad = commit();
    assert.equal(run().status, 1);
    const events = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.map(e => [e.outcome, e.candidate, e.current]), [
      ['published', id, id], ['unchanged', id, id], ['failed', bad, id]
    ]);
    env.PRACTICE_UPDATE_LOG = root;
    env.PRACTICE_REPO_REF = id;
    const result = run();
    assert.equal(result.status, 0);
    assert.match(result.stderr, /Cannot write the practice update log/);
  });

  it('looks once with --once, and says how it went', () => {
    const id = commit();
    const env = environment({ PRACTICE_SYNC_DIR: '', STATE_DIRECTORY: directory });
    assert.deepStrictEqual(once(LOCAL_TOOL, ['--once'], env),
      { status: 0, stdout: `The practice quizzes are now those of commit ${id}.\n`, stderr: '' });
    assert.deepStrictEqual(once(LOCAL_TOOL, ['--once'], env), { status: 0, stdout: '', stderr: '' });
    const { status, stderr } = once(LOCAL_TOOL, ['--once'], { ...env, PRACTICE_REPO_REF: 'gone' });
    assert.strictEqual(status, 1);
    assert.match(stderr, /^The practice quizzes stay as they are: the repository has no branch "gone"/);
  });

  it('says at its start if the version in use would be refused today, but not at every look from cron', async () => {
    const old = publishedByAnOlderHelper();
    symlinkSync(`releases/${old}`, join(directory, 'current'));
    assert.deepStrictEqual(once(LOCAL_TOOL, ['--once'], environment()), { status: 0, stdout: '', stderr: '' });
    const helper = start(process.execPath, [LOCAL_TOOL], environment());
    await printed(helper, /stay as they are: commit [0-9a-f]{40} is in use, but[^]*Remove "secret"/);
    assert.strictEqual(helper.exitCode, null);
    assert.strictEqual(inUse('.commit').trim(), old);
  });

  it('explains what is missing or wrong', () => {
    const cases = [
      [[], { PRACTICE_REPO: '' }, /^PRACTICE_REPO is not set/],
      [[], { PRACTICE_SYNC_DIR: '' }, /^PRACTICE_SYNC_DIR is not set/],
      [[], {}, /^the repository must be an https:\/\/ address/],
      [['--twice'], {}, /^unknown argument --twice/],
      [[], { PRACTICE_REPO: 'https://example.org/a', PRACTICE_SYNC_INTERVAL_MINUTES: '0' }, /^PRACTICE_SYNC_INTERVAL_MINUTES must be/]
    ];
    for (const [args, env, message] of cases) {
      const { status, stderr } = once(TOOL, args, environment(env));
      assert.strictEqual(status, 2);
      assert.match(stderr, message);
      assert.match(stderr, /\nUsage: pnpm practice-sync/);
    }
  });

  it('brings a merged change to a running server when asked', async () => {
    const first = commit();
    const socket = join(root, 'sync.sock');
    // Left behind by a process that was killed.
    spawnSync(process.execPath, ['-e',
      `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, 'SIGKILL'))`]);
    assert.ok(existsSync(socket));
    const sync = start(process.execPath, [LOCAL_TOOL], environment({
      PRACTICE_SYNC_LISTEN: socket, PRACTICE_SYNC_MIN_SECONDS: '0.1'
    }));
    await printed(sync, new RegExp(`now those of commit ${first}`));
    await printed(sync, /Listening for POST/);

    const port = await new Promise((resolve) => {
      const probe = createServer().listen(0, () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
    });
    const server = start(process.execPath, [SERVER], {
      ...clean, PORT: String(port), PRACTICE_CATALOG: join(directory, 'current/practice.json'), PRACTICE_CATALOG_WATCH_SECONDS: '0.05'
    });
    await printed(server, /Quizzy backend listening/);
    const served = async () => (await fetch(`http://localhost:${port}/api/practice`)).json();
    assert.strictEqual((await served()).version, first);

    write('practice.json', catalogOf('one', 'two'));
    const second = commit();
    assert.deepStrictEqual(await send(socket, 'POST', '/api/practice/refresh', '{}'), [202, undefined]);
    await until(async () => (await served()).version === second, () => `${sync.output}${server.output}`);
    assert.deepStrictEqual((await served()).quizzes.map(({ id }) => id), ['one', 'two']);

    sync.kill('SIGTERM');
    assert.strictEqual(await sync.exited, 0);
  });

  it('serves the socket systemd hands over, and goes on when it cannot listen', async () => {
    commit();
    const socket = join(root, 'passed.sock');
    const owner = createServer();
    await new Promise((resolve) => owner.listen(`${socket}-first`, resolve));
    try {
      // systemd knows the pid of the process it starts; a shell that becomes it does, too.
      const sync = start('/bin/sh', ['-c', `LISTEN_FDS=1 LISTEN_PID=$$ exec "${process.execPath}" "${LOCAL_TOOL}"`],
        environment({ PRACTICE_SYNC_MIN_SECONDS: '0.1' }), ['ignore', 'pipe', 'pipe', owner._handle.fd]);
      await printed(sync, /Listening for POST/);
      // Closing it removes the file by the name it was made with; keep the socket.
      renameSync(`${socket}-first`, socket);
      owner._handle.close();
      assert.deepStrictEqual(await send(socket, 'POST', '/api/practice/refresh'), [202, undefined]);

      const other = start(process.execPath, [LOCAL_TOOL], environment({ PRACTICE_SYNC_LISTEN: join(root, 'no/such/dir.sock') }));
      await printed(other, /Not listening for refresh requests: /);
      assert.strictEqual(other.exitCode, null);
    } finally {
      owner.close();
    }
  });
});
