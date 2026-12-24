/**
 * Copies the practice quizzes of a git repository to a directory a Quizzy
 * server reads; practice-sync.js runs it.
 *
 * Whoever can write to the repository decides what is in it, so nothing of it is
 * trusted. There is never a working tree: git only downloads the objects into a
 * bare, temporary repository, where a hook, a link or a submodule is just data.
 * What to copy is decided from the listing (@quizzy/core/practice-files.js), and
 * this module writes those files itself, as ordinary files.
 *
 *   <directory>/releases/<commit>/   one version, complete, never changed again
 *   <directory>/current              a link to the version in use
 *
 * The link is replaced in one step, so a reader sees one version or the other.
 *
 * Every version is checked before the link moves to it, also one that is still
 * here from before: the Quizzy that published it may have been less strict than
 * the one installed now.
 */
import { check } from './practice-check.js';
import { execFile } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { selectPracticeFiles, MAX_PRACTICE_FILE_BYTES } from '@quizzy/core/practice-files.js';

const run = promisify(execFile);

const CATALOG = 'practice.json';
/** Versions kept: one in use, one a reader may still be loading, one to spare. */
const KEPT_RELEASES = 3;
const WORK_PREFIX = '.work-';
const GIT_TIMEOUT_MS = 2 * 60 * 1000;
/** Enough to list some 100,000 files. */
const MAX_LISTING_BYTES = 16 * 1024 * 1024;

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

/** More problems than this do not help whoever reads the log. */
const MAX_PROBLEMS = 20;
/** The pause before a version is checked again whose check may have failed by chance. */
const RETRY_MS = 10 * 60 * 1000;
const MAX_RETRY_MS = 24 * 60 * 60 * 1000;

/** The version cannot be used: whoever asks and however often, unless `temporary`. */
class RefusedError extends Error {
  constructor(problems, { temporary = false } = {}) {
    const more = problems.length - MAX_PROBLEMS;
    super([...problems.slice(0, MAX_PROBLEMS), ...(more > 0 ? [`... and ${more} more`] : [])].join('\n  '));
    this.temporary = temporary;
  }
}

/**
 * What git gets to see of the environment: the way to the network, and nothing
 * that could make it ask for a password, run a helper or use another protocol.
 */
function gitEnvironment(home, protocols) {
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: protocols,
    // A file left out for its size stays out, instead of being fetched after all.
    GIT_NO_LAZY_FETCH: '1'
  };
  for (const name of ['http_proxy', 'https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY', 'GIT_SSL_CAINFO']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

/**
 * @param {object} options
 * @param {string} options.repository An https URL without credentials.
 * @param {string} [options.ref] A branch, or the full id of a commit to stay at.
 * @param {string} options.directory Where to keep the versions. Has to exist.
 * @param {boolean} [options.allowFile] Also accept a `file:` URL. For the tests.
 * @param {(message: string) => void} [options.warn]
 * @param {number} [options.retryMs] See RETRY_MS. Doubled after each further failure.
 * @param {boolean} [options.checkCurrent] Whether the first update() that finds
 *   nothing new checks the version in use, which an earlier process published.
 * @returns {{update: () => Promise<string|null>}} `update` looks for a new
 *   version and switches to it: its commit, or null if there is nothing new.
 *   Rejects if the repository cannot be read, or the version not be used; the
 *   version in use then stays, also if it is the one that fails the check.
 */
export function createPracticeRepository({
  repository, ref = 'main', directory, allowFile = false, warn = console.warn, retryMs = RETRY_MS, checkCurrent = true
}) {
  const url = URL.parse(repository);
  if (!url || !(url.protocol === 'https:' || (allowFile && url.protocol === 'file:'))) {
    throw new Error(`the repository must be an https:// address, not ${JSON.stringify(repository)}`);
  }
  if (url.username || url.password) {
    throw new Error('the address of the repository must not contain a user name or password; it has to be public');
  }
  if (!BRANCH.test(ref) || ref.includes('..')) {
    throw new Error(`${JSON.stringify(ref)} is not the name of a branch or the id of a commit`);
  }

  const releases = join(directory, 'releases');
  const current = join(directory, 'current');
  const protocols = allowFile ? 'https:file' : 'https';
  // The version last refused: its commit, how often, and when to check it again.
  let refused = null;
  let candidate = null;
  // The version in use, once it has passed the check of this process.
  let checked = checkCurrent ? null : currentCommit();

  async function git(args, { cwd = directory, maxBuffer = MAX_LISTING_BYTES, encoding = 'utf8', input } = {}) {
    const config = ['credential.helper=', 'http.lowSpeedLimit=1000', 'http.lowSpeedTime=30', 'transfer.fsckObjects=true'];
    const child = run('git', [...config.flatMap((setting) => ['-c', setting]), ...args], {
      cwd, env: gitEnvironment(directory, protocols), maxBuffer, encoding, timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL'
    });
    // A git that fails early no longer reads; its exit status says why.
    child.child.stdin.on('error', () => {}).end(input);
    try {
      return (await child).stdout;
    } catch (err) {
      // git's own words, on one line: "fatal: unable to access ...".
      const said = String(err.stderr ?? '').trim().replace(/\s*\n\s*/g, ' | ');
      throw new Error(`git ${args[0]} failed: ${said || err.message}`);
    }
  }

  /** The commit to be at. */
  async function wantedCommit() {
    if (COMMIT.test(ref)) return ref;
    const answer = await git(['ls-remote', '--', repository, `refs/heads/${ref}`]);
    const commit = answer.split('\t')[0];
    if (!COMMIT.test(commit)) throw new Error(`the repository has no branch "${ref}"`);
    return commit;
  }

  /** The commit in use, or null. */
  function currentCommit() {
    try {
      return basename(readlinkSync(current));
    } catch {
      return null;
    }
  }

  /** Every file of `commit`, as selectPracticeFiles() wants them, with the object's id. */
  async function listFiles(cwd, commit) {
    const entries = (await git(['ls-tree', '-r', '-z', commit], { cwd })).split('\0').filter(Boolean).map((line) => {
      const [, mode, type, id, path] = /^(\d+) (\w+) (\w+)\t(.*)$/s.exec(line);
      return { path, mode, type, id, size: 0 };
    });
    const blobs = entries.filter(({ type }) => type === 'blob');
    const sizes = (await git(['cat-file', '--batch-check=%(objectsize)'], {
      cwd, input: blobs.map(({ id }) => `${id}\n`).join('')
    })).split('\n');
    // "<id> missing": left out of the download, because it is too large.
    blobs.forEach((blob, index) => { blob.size = /^\d+$/.test(sizes[index]) ? Number(sizes[index]) : null; });
    return entries;
  }

  /** What the author check says, with the rules and the renderer of this server. */
  async function assertUsable(release) {
    const { errors, temporary } = await check(release);
    if (errors.length > 0) throw new RefusedError(errors, { temporary });
  }

  /** Downloads `commit` and puts its files into `releases`, all of them or none. */
  async function download(commit) {
    const work = mkdtempSync(join(directory, WORK_PREFIX));
    try {
      const cwd = join(work, 'repository.git');
      await git(['init', '--quiet', '--bare', cwd]);
      await git(['remote', 'add', 'origin', repository], { cwd });
      // This one commit without its history, and without oversized files.
      await git(['fetch', '--quiet', '--no-tags', '--depth=1',
        `--filter=blob:limit=${MAX_PRACTICE_FILE_BYTES + 1}`, 'origin', commit], { cwd });

      const { files, problems } = selectPracticeFiles(await listFiles(cwd, commit));
      if (!files.some(({ path }) => path === CATALOG)) problems.push(`there is no ${CATALOG}.`);
      if (problems.length > 0) throw new RefusedError(problems);

      const release = join(work, 'release');
      mkdirSync(release);
      for (const { path, id } of files) {
        const content = await git(['cat-file', 'blob', id], {
          cwd, encoding: 'buffer', maxBuffer: MAX_PRACTICE_FILE_BYTES + 1
        });
        if (path === CATALOG) assertCatalog(content);
        mkdirSync(join(release, dirname(path)), { recursive: true });
        writeFileSync(join(release, path), content);
      }
      // A restart reads current from disk. Validate before moving that link.
      await assertUsable(release);
      writeFileSync(join(release, '.commit'), `${commit}\n`);
      makeReadable(release);
      mkdirSync(releases, { recursive: true });
      chmodSync(releases, 0o755);
      renameSync(release, join(releases, commit));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  function switchTo(commit) {
    const next = join(directory, '.next');
    rmSync(next, { force: true });
    symlinkSync(join('releases', commit), next);
    renameSync(next, current);
  }

  /** Removes old versions, and what an interrupted download left behind. */
  function tidyUp(commit) {
    const old = readdirSync(releases)
      .filter((name) => name !== commit)
      .map((name) => ({ path: join(releases, name), time: statSync(join(releases, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
      .slice(KEPT_RELEASES - 1)
      .map(({ path }) => path);
    const left = readdirSync(directory).filter((name) => name.startsWith(WORK_PREFIX)).map((name) => join(directory, name));
    for (const path of [...old, ...left]) {
      try {
        rmSync(path, { recursive: true, force: true });
        // coverage: only a disk that fails, or a directory made read-only by hand
        /* node:coverage ignore next 3 */
      } catch (err) {
        warn(`cannot remove ${path}: ${err.message}`);
      }
    }
  }

  async function update() {
    candidate = null;
    const commit = await wantedCommit();
    candidate = commit;
    const inUse = commit === currentCommit();
    // A version once refused is not downloaded and rendered again every few minutes.
    if ((inUse && commit === checked) || (commit === refused?.commit && Date.now() < refused.retryAt)) return null;
    try {
      const release = join(releases, commit);
      // Still there after going back to an earlier commit.
      if (existsSync(release)) await assertUsable(release);
      else await download(commit);
    } catch (err) {
      if (!(err instanceof RefusedError)) throw err;
      const times = commit === refused?.commit ? refused.times + 1 : 1;
      const pause = err.temporary ? Math.min(retryMs * 2 ** (times - 1), MAX_RETRY_MS) : Infinity;
      refused = { commit, times, retryAt: Date.now() + pause };
      const verdict = inUse
        ? `is in use, but ${err.temporary ? 'cannot be checked for now' : 'this version of Quizzy would not publish it'}`
        : `cannot be used${err.temporary ? ' for now' : ''}`;
      throw new Error(`commit ${commit} ${verdict}:\n  ${err.message}`);
    }
    checked = commit;
    if (commit === refused?.commit) refused = null;
    if (inUse) return null;
    switchTo(commit);
    tidyUp(commit);
    return commit;
  }

  return {
    update,
    status: () => ({ candidate, current: currentCommit(), refused: refused !== null && candidate === refused.commit })
  };
}

/** A main catalog that is not even JSON would replace every quiz by none. */
function assertCatalog(content) {
  try {
    JSON.parse(content.toString('utf8'));
  } catch (err) {
    throw new RefusedError([`${CATALOG} is not valid JSON: ${err.message}`]);
  }
}

/** For the Quizzy server, which is another user, whatever this one's umask is. */
function makeReadable(directory) {
  chmodSync(directory, 0o755);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) makeReadable(path);
    else chmodSync(path, 0o644);
  }
}
