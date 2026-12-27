#!/usr/bin/env node
/**
 * Keeps the practice quizzes of a Quizzy server up to date with a git
 * repository, so that a merged change appears without anybody touching the
 * server. A process of its own, on purpose: it needs the network and a directory
 * to write to, and the Quizzy backend, which holds every running lecture, should
 * have neither. The backend only reads the result (PRACTICE_CATALOG,
 * PRACTICE_CATALOG_WATCH_SECONDS). See docs/operations/DEPLOY.md, §11d.
 *
 * Usage:  pnpm practice-sync [--once]
 *
 * It looks for a new version every PRACTICE_SYNC_INTERVAL_MINUTES, and, if it is
 * given a socket, whenever somebody sends `POST /api/practice/refresh`. That
 * request needs no password, because there is nothing to gain from it: it says
 * nothing and is told nothing. It only makes the next look at the repository
 * happen sooner, at most once every PRACTICE_SYNC_MIN_SECONDS, however many arrive.
 *
 * With --once it looks a single time and exits: 0 if it switched to a new version
 * or found none, 1 if the update failed. Wrong settings end it with 2 in either case.
 */
import { lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { logPracticeUpdate } from '@quizzy/server/practice-update-log.js';
import { createPracticeRepository } from './practice-repository.js';

const REFRESH_PATH = '/api/practice/refresh';
/** The first file descriptor systemd hands over (sd_listen_fds). */
const FIRST_PASSED_FD = 3;
/** The longest delay a timer can hold. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Runs `check` now, then every `intervalMs`, and sooner on request -- but never
 * twice within `minMs`, and never two at a time. A request is not dropped: one
 * that comes too early, or while a check is running (which may have looked just
 * before the change), leads to one more check as soon as that is allowed.
 *
 * @param {{check: () => Promise<void>, intervalMs: number, minMs: number}} options
 *   `check` must not reject.
 */
export function createSchedule({ check, intervalMs, minMs }) {
  let timer = null;
  let due = Infinity;
  let lastStart = -Infinity;
  let running = false;
  let requested = false;

  function plan(at) {
    if (at >= due) return;
    clearTimeout(timer);
    due = at;
    // Never longer than the interval, even if the clock was set back meanwhile.
    timer = setTimeout(run, Math.min(Math.max(0, at - Date.now()), intervalMs, MAX_DELAY_MS));
  }

  async function run() {
    due = Infinity;
    running = true;
    lastStart = Date.now();
    await check();
    running = false;
    plan(lastStart + (requested ? minMs : intervalMs));
    requested = false;
  }

  return {
    start: () => plan(Date.now()),
    request() {
      if (running) requested = true;
      else plan(Math.max(Date.now(), lastStart + minMs));
    }
  };
}

/**
 * The one address there is. The body, if any (a GitHub webhook sends one), is
 * discarded unread. The limits are for whoever gets past the proxy's.
 */
export function createRefreshServer(onRequest) {
  const server = createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 5000, requestTimeout: 10_000 }, (req, res) => {
    const answer = (status, headers = {}) => {
      // Not before the body is through: closing the connection on somebody who is
      // still sending would look like a failure to them.
      req.resume().on('end', () => res.writeHead(status, { 'Content-Length': 0, ...headers }).end());
    };
    if (req.url.split('?')[0] !== REFRESH_PATH) return answer(404);
    if (req.method !== 'POST') return answer(405, { Allow: 'POST' });
    onRequest();
    return answer(202);
  });
  server.maxConnections = 50;
  return server;
}

/**
 * Where to listen, as server.listen() takes it: the socket systemd passed on,
 * else PRACTICE_SYNC_LISTEN (`/path/to.sock` or `host:port`), else null.
 */
export function listenOptions(env, pid = process.pid) {
  if (Number(env.LISTEN_PID) === pid && Number(env.LISTEN_FDS) >= 1) return { fd: FIRST_PASSED_FD };
  const address = env.PRACTICE_SYNC_LISTEN;
  if (!address) return null;
  if (address.startsWith('/')) return { path: address };
  const [, host, port] = /^\[?([^\]]+)\]?:(\d{1,5})$/.exec(address) ?? [];
  if (!host) throw new Error(`PRACTICE_SYNC_LISTEN must be a /path or host:port, not ${JSON.stringify(address)}`);
  return { host, port: Number(port) };
}

/** A process that was killed leaves its socket file behind, and nobody can listen there. */
function removeStaleSocket(path) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
}

function positiveNumber(env, name, fallback) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, not ${JSON.stringify(env[name])}`);
  return value;
}

/**
 * @param {string[]} args
 * @param {Record<string, string|undefined>} env
 * @param {object} [overrides] For createPracticeRepository(); the tests' only.
 */
export async function main(args, env, overrides = {}) {
  let practice;
  let intervalMs;
  let minMs;
  let listen;
  try {
    if (args.some((arg) => arg !== '--once')) throw new Error(`unknown argument ${args.join(' ')}`);
    if (!env.PRACTICE_REPO) throw new Error('PRACTICE_REPO is not set: the https:// address of the repository');
    // systemd names the StateDirectory= of the unit in STATE_DIRECTORY.
    const directory = env.PRACTICE_SYNC_DIR || env.STATE_DIRECTORY;
    if (!directory) throw new Error('PRACTICE_SYNC_DIR is not set: the directory to keep the quizzes in');
    practice = createPracticeRepository({
      repository: env.PRACTICE_REPO,
      ref: env.PRACTICE_REPO_REF || undefined,
      directory,
      // From cron, every look would be the first one and render all quizzes.
      checkCurrent: !args.includes('--once'),
      ...overrides
    });
    intervalMs = positiveNumber(env, 'PRACTICE_SYNC_INTERVAL_MINUTES', 10) * 60_000;
    minMs = positiveNumber(env, 'PRACTICE_SYNC_MIN_SECONDS', 60) * 1000;
    listen = listenOptions(env);
  } catch (err) {
    console.error(`${err.message}\nUsage: pnpm practice-sync [--once]; see docs/operations/DEPLOY.md, section 11d`);
    process.exitCode = 2;
    return;
  }

  const record = (outcome) => logPracticeUpdate(env.PRACTICE_UPDATE_LOG, {
    service: 'sync', outcome, ...practice.status()
  });
  const check = async () => {
    try {
      const commit = await practice.update();
      record(commit ? 'published' : practice.status().refused ? 'refused' : 'unchanged');
      if (commit) console.log(`The practice quizzes are now those of commit ${commit}.`);
      return true;
    } catch (err) {
      record('failed');
      console.error(`The practice quizzes stay as they are: ${err.message}`);
      return false;
    }
  };

  if (args.includes('--once')) {
    process.exitCode = await check() ? 0 : 1;
    return;
  }

  console.log(`Following ${env.PRACTICE_REPO}, looking every ${intervalMs / 60_000} min.`);
  const schedule = createSchedule({ check, intervalMs, minMs });
  schedule.start();

  if (listen) {
    if (listen.path) removeStaleSocket(listen.path);
    const server = createRefreshServer(() => schedule.request());
    // Without it, changes still arrive, only later.
    server.on('error', (err) => console.error(`Not listening for refresh requests: ${err.message}`));
    server.listen(listen, () => console.log(`Listening for POST ${REFRESH_PATH}.`));
  }
  process.on('SIGTERM', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main(process.argv.slice(2), process.env);
}
