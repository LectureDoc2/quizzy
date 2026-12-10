# Quizzy — Local Development

How to run the Quizzy server on your own machine and how to test it. Installing it
on a production host is described in [DEPLOY.md](DEPLOY.md), keeping that host up to
date in [UPDATE.md](UPDATE.md).

A Quizzy server is two programs, the backend and Caddy
([ARCHITECTURE.md](ARCHITECTURE.md) explains the division). Development runs both,
exactly as production does.

---

## 1. Prerequisites

- **Node.js 26**, the version CI tests against. Any installation works here, `nvm`
  included.
- **pnpm**, in the version pinned by `packageManager` in `package.json`.
  `npm install --global corepack && corepack enable` provides it (Node.js 25+ no
  longer ships corepack). A standalone pnpm works too: it switches to the pinned
  version by itself.
- **Caddy** — on macOS `brew install caddy`.
- **mkcert**, only for HTTPS (§4) — on macOS `brew install mkcert`.

---

## 2. Install and build

From the repository root, which installs the workspace and both packages at once:

```bash
pnpm install
pnpm build            # writes dist/
```

`dist/` is git-ignored, so build after every checkout and every pull. Variants:

| Command | Effect |
|---|---|
| `pnpm build` | Full build: the component (versioned and moving URL) and the application pages |
| `pnpm build --minify` | The same, minified — as with `NODE_ENV=production` |
| `pnpm watch` | Rebuilds the browser code on every change |
| `pnpm clean` | Removes `dist/` |

Two limits of `pnpm watch`: HTML, CSS, KaTeX and the highlighting stylesheet are
copied **once** at start, so restart it after changing them; and it writes only the
moving `/component/ld-quiz.js`, not the versioned `/component/<version>/` copy.
The pages in `packages/server/web/` use the moving URL; for anything that pins the
versioned one, run `pnpm build`.

---

## 3. Run it over HTTP on localhost

The simplest setup needs no certificate. Browsers treat `http://localhost` as a
secure context, so the Web Crypto API that the presenter's side needs is available.

Terminal 1, the backend (port 3000 by default):

```bash
pnpm start
```

`pnpm dev` does `pnpm build` first and then the same. To restart the backend
automatically whenever its sources change, use
`pnpm --filter ld-quiz-server dev` (Node's `--watch`).

Terminal 2, Caddy, from the repository root:

```bash
CADDY_HOST=http://localhost:8080 HTTP_PORT=8080 caddy run --config Caddyfile
```

Open <http://localhost:8080/demo.html>.

The two configurations in `.claude/launch.json` run the same setup, with the
backend on port 3100 instead (`PORT=3100` for the backend, `BACKEND_PORT=3100` for
Caddy).

---

## 4. Run it over HTTPS (other devices on the network)

To try a lecture with real phones on the same Wi-Fi, the server has to be reached by
its LAN address instead of `localhost` — and there browsers grant the Web Crypto API
only over HTTPS. The snippet `caddy/tls-mkcert.txt` gives Caddy a locally trusted
certificate for that.

**Create the certificate once.** The snippet loads `192.168.178.161+4.pem` and
`192.168.178.161+4-key.pem` from the repository root (both git-ignored), so write
the certificate under exactly these names, whatever addresses it covers. Replace
`192.168.178.161` by your machine's LAN address (`ipconfig getifaddr en0` on macOS):

```bash
mkcert -install       # once per machine: creates a local CA and trusts it here
mkcert -cert-file 192.168.178.161+4.pem -key-file 192.168.178.161+4-key.pem \
  192.168.178.161 localhost 127.0.0.1 ::1
```

**Run Caddy** with the backend from §3 still running:

```bash
# https://localhost/demo.html
CADDY_HOST=localhost TLS_CONFIG=caddy/tls-mkcert.txt caddy run --config Caddyfile

# https://192.168.178.161/demo.html, also from other devices
CADDY_HOST=192.168.178.161 TLS_CONFIG=caddy/tls-mkcert.txt caddy run --config Caddyfile
```

A phone trusts the certificate only once mkcert's root CA is installed on it;
`mkcert -CAROOT` prints the directory containing `rootCA.pem`. Never copy the
`rootCA-key.pem` next to it anywhere: it lets its holder issue certificates your
machine trusts.

---

## 5. Try it out

- **`/demo.html`** offers encrypted demo quizzes (password `test123`) and an
  unencrypted one. Starting one opens the control window; join as a participant
  through the QR code or the join link, e.g. from a phone (§4) or a second browser
  window.
- **`/practice.html`** lists the quizzes of the practice catalog (see "Practice
  Mode" in the README). After editing the catalog, restart the backend or send it
  `kill -HUP <pid>` to make it read the catalog again.
- **`/documentation.html`** is the documentation for quiz authors, with the
  authoring tools (check, encrypt, generate a secret, prepare source code, prepare formulas); the tools and their
  command-line counterparts are described under "Validate and Encrypt the Quiz"
  in the README. `/tools.html` only redirects there.

To embed `<ld-quiz>` in a page served from elsewhere — a LectureDoc2 deck on its own
development server, say — point its `server-url` attribute at the Caddy address
from §3 or §4. With the default `ALLOWED_ORIGINS` nothing else needs configuring.

---

## 6. Tests

The server package uses Node's built-in test runner:

```bash
pnpm test                                   # unit and integration tests, coverage gate
pnpm --filter ld-quiz-server test:watch     # the same, re-run on change
pnpm test:browser                           # Playwright tests of the pages
pnpm test:all                               # both suites
```

The unit and integration tests cover room state (participant lifecycle, game flow,
scoring), math rendering, syntax highlighting and the order the two run in, name
validation, network address discovery, the server's HTTP API, CORS headers and
WebSocket message flow, and the integration contract (`/api/config` and the
protocol handshake). Encryption is tested in
[`@lecturedoc2/libcrypto`](https://github.com/LectureDoc2/ld-libcrypto), where it
is implemented.

The browser tests need Chromium, which a fresh checkout does **not** have, because
Playwright's postinstall is blocked (see "About dependency build scripts" in
DEPLOY.md §9). Install it once, explicitly:

```bash
pnpm --filter ld-quiz-server exec playwright install chromium
```

Or point the tests at a browser that is already on the machine:

```bash
PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome pnpm test:browser
```

Neither suite needs Caddy or a running backend; the tests start their own servers.
CI (`.github/workflows/ci.yml`) runs both suites and the build on every push to
`main` and on every pull request.

### Coverage

`pnpm test` runs the unit and integration tests with Node's built-in coverage
(`packages/server/test/coverage.js`). It fails unless every line of the server
(`packages/server/src`), of `packages/ld-quiz/src/protocol.js` and of the two
command-line tools in `tools/` was run. The summary at the end lists the lines
no test reached, and every line that is marked as an exception, with its reason
(see AGENTS.md, "Keep statement coverage at 100 %"). The browser tests do not
count towards it.

```bash
pnpm --filter ld-quiz-server exec node test/coverage.js test/rooms.test.js
```

runs only the given test files. It lists what they leave uncovered without
failing. The full report is written to `packages/server/coverage/lcov.info`,
which editors and `genhtml` can show line by line:

```bash
genhtml packages/server/coverage/lcov.info -o packages/server/coverage/html
```

---

## 7. Configuration

Development and production read the same variables. The complete lists are in
DEPLOY.md: Caddy's in [§10c](DEPLOY.md#10c-create-the-environment-file), the
backend's in [§13](DEPLOY.md#13-backend-configuration).

---

## 8. Translations

The participant pages (`join.html`, `practice.html`) are translated; how the
language is chosen is described under "Language" in
[ARCHITECTURE.md](ARCHITECTURE.md). To see a page in a language other than your
browser's, append `?lang=de` or `?lang=en`, e.g. `/practice.html?lang=de`.

**Where the texts are.** One resource file per language in
`packages/server/web/locales/` (`en.json`, `de.json`), registered in
`locales/index.js`. English is the reference and the fallback for any missing
key. The files are flat objects from a dotted key to a text:

```json
"results.score": "Score: {score}",
"practiceList.questionCount": { "one": "{count} question", "other": "{count} questions" }
```

- `{name}` is a placeholder. Numbers in placeholders are formatted for the
  language (`12.345,5` in German), but not grouped below five digits, so a year
  stays `1990`.
- An object is a set of plural forms, chosen by the `count` parameter. Which
  forms a language needs is CLDR's answer, i.e.
  `new Intl.PluralRules(tag).resolvedOptions().pluralCategories`: German and
  English need `one` and `other`; Polish, for instance, also `few` and `many`.
- `error.<code>` translates the error the server sent with that `code`.
- German addresses the student as "Sie".

**Using a text.** In page code, `t('results.score', { score })`; inside an HTML
template, `html(...)`, which escapes. Static text in an HTML file is an empty
element with `data-i18n="key"`, filled by `translatePage()`. Never write the
English text into the HTML as well: the resource file is the only copy.

**Adding a language.** Copy `en.json` to `<tag>.json` (a BCP 47 tag such as `fr`
or `pt-BR`), translate every value, and add the file to `LOCALES` in
`locales/index.js`. `pnpm test` (`test/i18n.test.js`) then checks every
registered language: the same keys as English, the same placeholders in each
text, every plural form the language needs, every key the pages use, and a
translation for every error code the server sends.

The browser tests run in English (`openPage()` in `test/browser/harness.js` sets
`locale: 'en-US'`), whatever the language of the machine running them; a test
that is about another language passes its own `locale`.
