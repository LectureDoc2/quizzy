/**
 * Shared harness for the browser tests.
 *
 * These tests exist because the most valuable properties of the control view
 * cannot be asserted in Node: whether the browser *executes* injected markup,
 * and whether the CSP actually blocks what it claims to. Both depend on a real
 * HTML parser and a real policy engine.
 */
import { assets, loadTheme, renderPage } from '../../themes/build.js';
import { chromium, webkit } from 'playwright';
import { build } from 'esbuild';
import { createServer, request } from 'http';
import { readFileSync } from 'fs';
import { extname, join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';
import { createHash } from 'crypto';
import { loopbackHost, hostForUrl, originFor } from '@quizzy/server/test/loopback.js';
import { PROTOCOL_VERSION } from '@lecturedoc2/quizzy/protocol';
import { quizTokensStylesheet } from '@lecturedoc2/quizzy/styles';

// Validate the installed name before using it in any screenshot cleanup path.
export const themeName = process.env.QUIZZY_THEME || 'default';
export const theme = loadTheme(themeName);
export const gallerySuffix = theme ? '-' + themeName : '';

// Compare CSS colors after resolving inherited tokens and normalizing syntax.
export function themeColor(page, property) {
  return page.evaluate(name => {
    const probe = document.createElement('span');
    probe.style.color = 'var(' + name + ')';
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, property);
}

/** Handshake messages carry a version; see packages/ld-quiz/src/protocol.js. */
const HANDSHAKE_TYPES = new Set([
  'create_room', 'join_room', 'rejoin_room', 'control_connect', 'room_status', 'start_practice'
]);

export const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');

/** KaTeX and highlight.js, served under /katex/ and /highlight/ as in production. */
export const VENDOR_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'vendor');

/** The component's sources, served unbundled under /component/. */
export const LD_QUIZ_ROOT = dirname(fileURLToPath(import.meta.resolve('@lecturedoc2/quizzy')));

/** The demo page's quizzes, which the build copies to /demo-quizzes/. */
export const DEMO_QUIZZES_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'demo-quizzes');

/**
 * A page script, bundled as build.js bundles it. The page scripts import
 * @quizzy/core, @lecturedoc2/quizzy/protocol and @lecturedoc2/libcrypto by
 * package name, which a browser cannot resolve, and the locales as JSON.
 */
const pageScripts = new Map();
function pageScript(path) {
  if (!pageScripts.has(path)) {
    pageScripts.set(path, build({
      entryPoints: [join(WEB_ROOT, path)], bundle: true, format: 'esm', write: false, logLevel: 'silent'
    }).then((result) => result.outputFiles[0].text));
  }
  return pageScripts.get(path);
}

const CONTENT_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

/**
 * Serve apps/web/src the way Caddy does in production: the application
 * at the root with its page scripts under /js/, the embeddable component under
 * /component/, and /ws and /api/* proxied to the backend.
 *
 * @param {number|null} backendPort Port to proxy /ws to, or null for no proxy.
 */
export async function startStaticServer(backendPort = null) {
  const server = createServer((req, res) => {
    let path = req.url.split('?')[0];
    if (backendPort !== null && path.startsWith('/api/')) {
      const upstream = request(
        { host: loopbackHost(), port: backendPort, path: req.url, method: req.method, headers: req.headers },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        }
      );
      upstream.on('error', () => res.writeHead(502).end('backend unavailable'));
      req.pipe(upstream);
      return;
    }
    // Written by build.js in production, from the component's tokens.
    if (path === '/styles/quiz-tokens.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' }).end(quizTokensStylesheet);
      return;
    }
    if (theme && path.startsWith('/theme/') && assets.includes(path.slice(7))) {
      res.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(path)] });
      res.end(readFileSync(new URL(path.slice(7), theme.dir)));
      return;
    }
    if (/^\/js\/[\w-]+\.js$/.test(path)) {
      pageScript(path).then(
        (code) => res.writeHead(200, { 'Content-Type': CONTENT_TYPES['.js'] }).end(code),
        () => res.writeHead(404).end('not found')
      );
      return;
    }
    let root = WEB_ROOT;
    if (path.startsWith('/component/')) {
      // The component is bundled into dist/component/ in production; the tests
      // serve its source directly.
      root = LD_QUIZ_ROOT;
      path = path.slice('/component'.length);
    } else if (path.startsWith('/katex/') || path.startsWith('/highlight/')) {
      root = VENDOR_ROOT;
    } else if (path.startsWith('/demo-quizzes/')) {
      root = DEMO_QUIZZES_ROOT;
      path = path.slice('/demo-quizzes'.length);
    }
    try {
      const body = readFileSync(join(root, path));
      res.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(path)] || 'text/plain' });
      res.end(path.endsWith('.html') ? renderPage(body.toString(), path.slice(1), theme) : body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });

  // Upgraded sockets are tracked so that close() can tear them down: an
  // http server will not finish closing while a hijacked connection is open,
  // which otherwise hangs the whole test process at teardown.
  const upgraded = new Set();

  if (backendPort !== null) {
    server.on('upgrade', (req, socket, head) => {
      upgraded.add(socket);
      socket.on('close', () => upgraded.delete(socket));
      // Tearing a proxied socket down mid-flight raises ECONNRESET on both
      // ends. Without a listener that becomes an uncaughtException and fails
      // the run even though every assertion passed.
      socket.on('error', () => {});
      const upstream = new WebSocket(`${originFor('ws', loopbackHost(), backendPort)}/ws`);
      upgraded.add(upstream);
      upstream.on('open', () => {
        const accept = createHash('sha1')
          .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
          .digest('base64');
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
          `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        const raw = upstream._socket;
        socket.pipe(raw);
        raw.pipe(socket);
        if (head && head.length) raw.write(head);
      });
      upstream.on('error', () => { try { socket.destroy(); } catch { /* gone */ } });
    });
  }

  const host = loopbackHost();
  await new Promise((resolve) => server.listen(0, host, resolve));
  return {
    server,
    origin: `http://${hostForUrl(host)}:${server.address().port}`,
    async close() {
      for (const item of upgraded) {
        try {
          if (typeof item.terminate === 'function') item.terminate();
          else item.destroy();
        } catch { /* already gone */ }
      }
      upgraded.clear();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

/**
 * A new page, in English unless `locale` says otherwise.
 *
 * Pinned because Playwright otherwise gives the page the machine's own locale,
 * and the participant pages speak the browser's language: on a computer set
 * to German, every assertion on English text would fail.
 *
 * @param {import('playwright').Browser} browser
 * @param {import('playwright').BrowserContextOptions} [options]
 */
export function openPage(browser, { locale = 'en-US', ...options } = {}) {
  return browser.newPage({ locale, ...options });
}

/**
 * Give a page a clock that is off, before it is opened. A test corrects it, as
 * a phone does, by setting `window.clockOffset` in the page.
 *
 * @param {import('playwright').Page} page
 * @param {number} offsetMs How far ahead the clock is; negative if it is slow.
 */
export async function setClockOff(page, offsetMs) {
  await page.addInitScript((ms) => {
    window.clockOffset = ms;
    const now = Date.now;
    Date.now = () => now() + window.clockOffset;
  }, offsetMs);
}

/**
 * What a page notices of a phone that was locked for `ms`: it was hidden, and
 * `performance.now()` stood still meanwhile. Needs setClockOff().
 */
export async function sleepPhone(page, ms) {
  await page.evaluate((slept) => {
    const turnScreen = (hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    turnScreen(true);
    window.clockOffset += slept;
    turnScreen(false);
  }, ms);
}

/**
 * Phones the layout tests run on, as Playwright context options. Sizes are CSS
 * pixels of the browser's viewport.
 */
export const PHONES = {
  // iPhone SE: the shortest screen still in use.
  'small iPhone': { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2 },
  // iPhone 15/16: the common case.
  'standard iPhone': { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3 },
  // Pro Max / Plus.
  'large iPhone': { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3 },
  // The narrowest common Android phone.
  'Android phone': { viewport: { width: 360, height: 800 }, deviceScaleFactor: 3 },
  // Safari's text zoom (aA) at 125 % on a 393 px phone, or an old 4" phone.
  'zoomed-in phone': { viewport: { width: 320, height: 568 }, deviceScaleFactor: 2 },
  // Little height, and Safari's toolbar is still there.
  'phone in landscape': { viewport: { width: 852, height: 393 }, deviceScaleFactor: 3 }
};
for (const phone of Object.values(PHONES)) Object.assign(phone, { isMobile: true, hasTouch: true });

const ENGINES = {
  chromium: { type: chromium, variable: 'PLAYWRIGHT_CHROMIUM_PATH', name: 'Chromium' },
  webkit: { type: webkit, variable: 'PLAYWRIGHT_WEBKIT_PATH', name: 'WebKit' }
};

/**
 * Launch Chromium, or WebKit (Safari's engine) for the phone layout tests.
 *
 * PLAYWRIGHT_CHROMIUM_PATH and PLAYWRIGHT_WEBKIT_PATH let a sandbox or CI
 * image point at a preinstalled browser instead of one downloaded by
 * `playwright install`.
 *
 * @param {'chromium'|'webkit'} [engine]
 */
export async function launchBrowser(engine = 'chromium') {
  const { type, variable, name } = ENGINES[engine];
  const executablePath = process.env[variable];
  try {
    return await type.launch(executablePath ? { executablePath } : {});
  } catch (cause) {
    // A missing browser is the expected state of a fresh checkout, because
    // pnpm-workspace.yaml blocks Playwright's postinstall on purpose. Left
    // alone, it surfaces as a failed `before` hook -- which the test runner
    // reports by cancelling every test beneath it, so the output is a column of
    // crosses against test names that are all perfectly fine. Say what actually
    // happened instead. The suites' after() hooks close the browser with
    // `browser?.close()` for the same reason: a plain call throws on the browser
    // that never launched, the servers started before it stay open, and the run
    // hangs instead of ending with this message.
    throw new Error(
      `${name} is not available, so the browser tests cannot run.\n` +
      `  Install it once:   pnpm --filter @quizzy/web exec playwright install ${engine}\n` +
      '  Or use an existing build:\n' +
      `                     ${variable}=/path/to/browser pnpm test:browser\n` +
      `  (Playwright said: ${cause.message.split('\n')[0]})`,
      { cause }
    );
  }
}

/** Mirrors ld-quiz.js hashQuiz(quiz, presenterName). */
export function tokenFor(name, quiz) {
  return createHash('sha256').update(`${name}\u0000${JSON.stringify(quiz)}`).digest('hex');
}

/** Await a specific message type on a buffered socket. */
export function connectSocket(url) {
  const ws = new WebSocket(url);
  ws.inbox = [];
  ws.waiters = [];
  // Swallow the reset that arrives when the server is closed at teardown; the
  // opening handshake still surfaces its own failure through ws.opened below.
  ws.on('error', () => {});
  ws.on('message', (data) => {
    ws.inbox.push(JSON.parse(data));
    for (const waiter of [...ws.waiters]) waiter();
  });
  ws.opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.take = (type, timeoutMs = 3000) =>
    new Promise((resolve, reject) => {
      const grab = () => {
        const i = ws.inbox.findIndex((m) => !type || m.type === type);
        return i === -1 ? undefined : ws.inbox.splice(i, 1)[0];
      };
      const immediate = grab();
      if (immediate) return resolve(immediate);
      const timer = setTimeout(() => {
        ws.waiters = ws.waiters.filter((w) => w !== check);
        reject(new Error(`timed out waiting for ${type || 'a message'}`));
      }, timeoutMs);
      const check = () => {
        const msg = grab();
        if (!msg) return;
        clearTimeout(timer);
        ws.waiters = ws.waiters.filter((w) => w !== check);
        resolve(msg);
      };
      ws.waiters.push(check);
    });
  ws.sendJson = (msg) => ws.send(JSON.stringify(
    HANDSHAKE_TYPES.has(msg.type) && msg.protocolVersion === undefined
      ? { protocolVersion: PROTOCOL_VERSION, ...msg }
      : msg
  ));
  return ws;
}
