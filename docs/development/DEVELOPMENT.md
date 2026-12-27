# Quizzy — Local Development

How to run the Quizzy server on your own machine and how to test it. Installing it
on a production host is described in [DEPLOY.md](../operations/DEPLOY.md), keeping that host up to
date in [UPDATE.md](../operations/UPDATE.md).

Start Caddy and the backend ([§3](#3-run-it-over-http-on-localhost)). Add the practice
helper only if you want Quizzy to follow a git repository automatically
([§5](#practice-quizzes-with-the-helper)).
[ARCHITECTURE.md](ARCHITECTURE.md#the-programs-on-the-server) describes the three programs.

Development uses the same programs and the same Caddyfile as production. What it leaves
out are the systemd units around them, and the separate service that renders the quizzes
([DEPLOY.md §11c](../operations/DEPLOY.md#11c-render-worker-service-recommended)):
locally, the backend and the helper start a short-lived process for each quiz themselves.

---

## 1. Prerequisites

- **Node.js 26**, the version CI tests against. Any installation works here, `nvm`
  included.
- **pnpm**, any version, installed any way: `npm install --global pnpm`,
  `brew install pnpm`, or pnpm's own installer. Inside the repository it switches
  by itself to the version `packageManager` in `package.json` pins.
- **Caddy** — on macOS `brew install caddy`.
- **mkcert**, only for HTTPS (§4) — on macOS `brew install mkcert`.

---

## 2. Install and build

From the repository root, which installs the dependencies of every package at once:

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

Watch mode rebuilds bundled JavaScript. Restart it after editing copied
files, including HTML, styles, the [theme](../operations/THEMING.md) files in `apps/web/themes/`, the
AI prompt and demo quizzes, and after changing the design tokens in
`packages/ld-quiz/src/quiz-styles.js`, which the build writes to
`/styles/quiz-tokens.css` for the pages. It clears `dist/` and writes only the
moving component URL. Use `pnpm build` for a [versioned bundle](ARCHITECTURE.md#which-files-belong-to-which-part).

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
`pnpm --filter @quizzy/server dev` (Node's `--watch`).

Terminal 2, Caddy, from the repository root:

```bash
CADDY_HOST=http://localhost:8080 HTTP_PORT=8080 caddy run --config deploy/caddy/Caddyfile
```

Open <http://localhost:8080/demo.html>.

**With a theme.** Caddy picks the [design](../operations/THEMING.md) from `QUIZZY_THEME` when
it starts. `pnpm build` generates the pages of every installed theme, so build
first and then start Caddy with the theme's name:

```bash
QUIZZY_THEME=dhbw CADDY_HOST=http://localhost:8080 HTTP_PORT=8080 caddy run --config deploy/caddy/Caddyfile
```

Restart Caddy to switch designs; unset or `default` serves the original one.
Rebuild after editing a file in `apps/web/themes/`, since Caddy serves the copies in
`dist/themes/<name>/`. A name that is not installed and built gives a 404 for
every page.

The two configurations in `.claude/launch.json` run the same setup on other ports, so
that it can run next to yours: the backend on 3100 (`PORT=3100`, and `BACKEND_PORT=3100`
for Caddy), Caddy on 8090 and its admin API on 2020 (`CADDY_ADMIN=localhost:2020`).

---

## 4. Run it over HTTPS (other devices on the network)

To try a lecture with real phones on the same Wi-Fi, the server has to be reached by
its LAN address instead of `localhost` — and there browsers grant the Web Crypto API
only over HTTPS. The snippet `deploy/caddy/tls/tls-mkcert.txt` gives Caddy a locally trusted
certificate for that.

**Create the certificate once.** The snippet loads `192.168.178.161+4.pem` and
`192.168.178.161+4-key.pem` from `deploy/caddy/certs/` (git-ignored), so write
the certificate there under exactly these names, whatever addresses it covers. Replace
`192.168.178.161` by your machine's LAN address (`ipconfig getifaddr en0` on macOS):

```bash
mkcert -install       # once per machine: creates a local CA and trusts it here
mkdir -p deploy/caddy/certs
mkcert -cert-file deploy/caddy/certs/192.168.178.161+4.pem \
  -key-file deploy/caddy/certs/192.168.178.161+4-key.pem \
  192.168.178.161 localhost 127.0.0.1 ::1
```

**Run Caddy** from the repository root, with the backend from §3 still running.
`TLS_CONFIG` is relative to the Caddyfile:

```bash
# https://localhost/demo.html
CADDY_HOST=localhost TLS_CONFIG=tls/tls-mkcert.txt caddy run --config deploy/caddy/Caddyfile

# https://192.168.178.161/demo.html, also from other devices
CADDY_HOST=192.168.178.161 TLS_CONFIG=tls/tls-mkcert.txt caddy run --config deploy/caddy/Caddyfile
```

A phone trusts the certificate only once mkcert's root CA is installed on it;
`mkcert -CAROOT` prints the directory containing `rootCA.pem`. Never copy the
`rootCA-key.pem` next to it anywhere: it lets its holder issue certificates your
machine trusts.

---

## 5. Try it out

| To try | Run | See |
|---|---|---|
| Live quizzes, exams, the authoring tools | Backend and Caddy | [below](#live-quizzes-exams-and-authoring-tools) |
| Practice quizzes you are editing | Backend and Caddy, with a local catalog | [Without the helper](#practice-quizzes-without-the-helper) |
| Practice quizzes that follow a git repository | Backend, Caddy and the helper | [With the helper](#practice-quizzes-with-the-helper) |
| Whether quiz files are correct | Nothing | [Without a server](#check-quiz-files-without-a-server) |
| The systemd units and the render service | A Linux host set up with [DEPLOY.md](../operations/DEPLOY.md) | [Only on Linux](#only-on-a-linux-host) |

All commands run from the root of the Quizzy checkout.

### Live quizzes, exams and authoring tools

Start the backend and Caddy as in §3 or §4.

- At `/demo.html`, start a quiz and join from a phone or another tab.
  The encrypted demos use `test123`. For the student-driven exam, join from two tabs.
- To change a demo, edit its JSON file in [apps/web/demo-quizzes](../../apps/web/demo-quizzes/).
  The bonus-points demo and both exam demos play the encrypted copy next to it, so
  [encrypt them again](../../AGENTS.md#keep-the-demo-page-current). Then run `pnpm build`, or
  restart watch mode, so that Caddy serves the new files.
- At `/documentation.html`, try the [authoring tools](../../README.md#3-validate-and-encrypt-the-quiz).

For a deck on another origin, set [`server-url`](../../packages/ld-quiz/README.md#attributes)
to the Caddy address from §3 or §4.

### Practice quizzes without the helper

The backend reads the [practice quizzes](../../README.md#practice-mode) from a catalog on
your disk. Use this to write quizzes, or to work on the practice pages.

Quizzy comes without practice quizzes. Clone
[quizzy-practice](https://github.com/LectureDoc2/quizzy-practice) next to the Quizzy checkout,
and start the backend with its catalog. The example uses `$PWD` because `pnpm start` runs the
backend in `apps/server`, where a relative path would begin:

```bash
git clone https://github.com/LectureDoc2/quizzy-practice.git ../quizzy-practice
PRACTICE_CATALOG="$PWD/../quizzy-practice/practice.json" pnpm start
```

Start Caddy as in §3 and open <http://localhost:8080/practice.html>.

After editing a quiz or a catalog, have the backend read them again. Running games go on
with the version they started with:

```bash
kill -HUP "$(lsof -ti tcp:3000 -sTCP:LISTEN)"
```

The backend's log says how many quizzes it loaded, and why it skipped one. Without
`PRACTICE_CATALOG`, it looks for `quizzes/practice.json` in the checkout. A fresh checkout
has no such file, so the page says that there are no quizzes.

### Practice quizzes with the helper

This is how a production server follows a repository
([DEPLOY.md §11d](../operations/DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional)).
Use it to work on the helper, or to see a branch of a practice repository as students
will. It needs `git` and three terminals.

Terminal 1, the helper. It keeps its downloads in a directory of its own, not in a clone:

```bash
mkdir -p ../quizzy-practice-sync
PRACTICE_REPO=https://github.com/LectureDoc2/quizzy-practice.git \
  PRACTICE_SYNC_DIR="$PWD/../quizzy-practice-sync" \
  PRACTICE_SYNC_LISTEN=localhost:3200 pnpm practice-sync
```

Terminal 2, the backend. It looks every five seconds whether the helper has switched to
another version, so the order in which you start the two does not matter:

```bash
PRACTICE_CATALOG="$PWD/../quizzy-practice-sync/current/practice.json" \
  PRACTICE_CATALOG_WATCH_SECONDS=5 pnpm start
```

Terminal 3, Caddy, which also has to know where the helper listens. Over HTTPS, put the
same variable in front of the command from §4:

```bash
PRACTICE_SYNC_UPSTREAM=localhost:3200 \
  CADDY_HOST=http://localhost:8080 HTTP_PORT=8080 caddy run --config deploy/caddy/Caddyfile
```

The first command shows which commit the backend uses, and nothing until it has loaded one.
The second asks the helper to look for a new one now, as a webhook does, and prints `202`:

```bash
curl -s http://localhost:8080/api/practice | grep -o '"version":"[^"]*"'
curl -sX POST -o /dev/null -w '%{http_code}\n' http://localhost:8080/api/practice/refresh
```

`202` only confirms the request: the look may have to wait, and the helper may refuse what it
finds. An update has reached the students once the first command prints its commit. Without a
request, the helper looks every ten minutes (`PRACTICE_SYNC_INTERVAL_MINUTES`).

| To see | Do this |
|---|---|
| A branch, for example of a pull request | Start the helper with `PRACTICE_REPO_REF=<branch>` as well. For a fork, change `PRACTICE_REPO` |
| One fixed version | Set `PRACTICE_REPO_REF` to the full id of a commit |
| A single look, as cron would do it | `pnpm practice-sync --once` with the same variables. It exits with 0 if it switched to a new version or found none, with 1 if the update failed, and with 2 if a setting is wrong. It does not check the version in use again, so 0 says nothing about those quizzes |
| A version with an error | Follow a branch with a broken quiz. The helper says what is wrong, and the version in use stays |
| Life without the helper | Stop it. The quizzes stay available, and the refresh address answers `502` |
| A first start | Stop the helper and the backend: a running backend keeps its quizzes in memory. Point both at a new, empty directory, and start the backend first. Its list is empty until the helper has published a version |

The helper only follows `https://` addresses that need no password. For quizzes you have
not pushed yet, use the setup without it. After a refresh request it waits until a minute has
passed since its last look; `PRACTICE_SYNC_MIN_SECONDS=5` shortens that.

### Check quiz files without a server

```bash
pnpm validate path/to/quiz.json             # one quiz
pnpm validate-practice ../quizzy-practice   # a whole practice repository
```

The second runs the checks that the helper runs before it publishes a version.

### Only on a Linux host

The units in DEPLOY.md need systemd: the hardening, the render service (§11c) and the
sockets the services share. The automated tests cover the code on both ends of these
sockets, but not the units. Try a change to them on a test host, with the
[verification checklist](../operations/DEPLOY.md#verification-checklist).

---

## 6. Tests

The unit and integration tests use Node's built-in test runner, the browser tests
Playwright. They are next to what they test:

| Directory | What it tests |
|---|---|
| `apps/server/test/` | The backend: rooms, exams, practice games, rendering, the API and the WebSocket |
| `packages/quiz-core/test/` | The quiz logic that the backend, the pages and the tools share |
| `packages/cli/test/` | The command-line tools and the practice helper |
| `apps/web/test/` | The pages' files, texts, themes, demos and documentation |
| `apps/web/test/browser/` | The pages in a browser |

```bash
pnpm test                                   # unit and integration tests, coverage gate
pnpm --filter @quizzy/server test:watch     # watch tests without the coverage gate
pnpm test:browser                           # Playwright tests of the pages
pnpm test:all                               # both suites
```

The unit and integration tests cover room state (participant lifecycle, game flow,
scoring), math rendering, syntax highlighting and the order the two run in, name
validation, network address discovery, the server's HTTP API, CORS headers and
WebSocket message flow, and the integration contract (`/api/config` and the
protocol handshake).

Practice quizzes are tested both ways: `apps/server/test/practice-catalog.test.js` and
`server-process.test.js` load a local catalog and switch to another one, as after an
update by the helper. `packages/cli/test/practice-sync.test.js` runs the helper against
small git repositories that it creates itself, so it needs `git` but no network.

The encryption itself is tested in
[`@lecturedoc2/libcrypto`](https://github.com/LectureDoc2/ld-libcrypto), where it
is implemented.

The browser tests need Chromium and WebKit (Safari's engine), which a fresh
checkout does **not** have, because Playwright's postinstall is blocked (see
"About dependency build scripts" in DEPLOY.md §9). Install them once,
explicitly, and again after Playwright is updated:

```bash
pnpm --filter @quizzy/web exec playwright install chromium webkit
```

Or point the tests at browsers that are already on the machine:

```bash
PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome PLAYWRIGHT_WEBKIT_PATH=/path/to/webkit pnpm test:browser
```

`apps/web/test/browser/sanitizer-parse.test.js` checks the quiz sanitizer against a real
HTML parser: it sanitizes markup known to be read one way by the sanitizer's
regular expressions and another way by a browser, inserts the result into a
page in Chromium and WebKit, and fails if an event handler, a `javascript:` link
or a script survives. When you change `apps/server/src/quiz-sanitizer.js`, add each way
around it you know of to that list.

Quiz markup may carry any `id`, class or data attribute, including those a
page uses for its own elements: a picture's arrowheads and gradients need ids.
So `quiz-client.js`, `answer-fields.js`, `exam-page.js`, `quiz-control.js` and `sortable-list.js` put quiz markup
only into slots. They find their own elements with `pageElement()`,
`pageQuery()` and `pageClosest()`, never with `document.getElementById()` or a
plain `querySelector()` or `closest()` that could reach into quiz markup. They
set `aria-describedby` and `aria-labelledby` with `ariaReference()` (see
`apps/web/src/js/quiz-markup.js`). Tests in `join-page.test.js`,
`practice-page.test.js`, `exam.test.js` and `control-view.test.js` play a quiz whose markup
carries every id that the page's HTML and script use, read from the sources
(`apps/web/test/browser/colliding-ids.js`). `ordering.test.js` and `control-view.test.js`
do the same for the classes and data attributes the pages look for.

### Phone layout

`apps/web/test/browser/phone-layout.js` walks through every screen a student sees, a
live quiz and a student-driven exam on `join.html` and a practice game from
`practice.html`, on six phone sizes, in Chromium and in WebKit. While a dialog is
open, only its own buttons count, as the browser blocks the rest. On each screen it checks that:

- nothing is wider than the screen;
- every button and field can be scrolled to at least 72 px above the bottom
  edge, where Safari on an iPhone takes the tap for its toolbar;
- every button and field is at least 44×44 px (links in running text are
  exempt);
- nothing covers a button or field;
- text fields use at least 16 px text, so that Safari does not zoom in.

An intended departure goes into `EXCEPTIONS` in that file, with its reason. The
run fails if an exception has no reason, or is no longer needed.

Every screen is also saved as a screenshot. Open
`apps/web/test-results/phone-layout/index.html` to see them all side by
side, by engine and phone. Each custom design has its own directory, for
example `phone-layout-dhbw/`. CI keeps both galleries in the
`phone-layout-screenshots` artifact of each run for seven days.

### Demo page

`apps/web/test/demo-page.test.js` (in `pnpm test`) checks the rules for the demo page
that AGENTS.md lists, and the page's overview table against the quiz files.
`apps/web/test/browser/demo-page.test.js` loads every demo into the page, opens the
encrypted ones with the page's password, and plays each demo quiz on a 360 px
phone in Chromium. It fails if anything is wider than the screen or a code
block needs scrolling, and saves every question as a screenshot in
`apps/web/test-results/demo-quizzes/` or `demo-quizzes-<theme>/`.

Neither suite needs Caddy, a running backend or the helper; the tests start what they need.
CI (`.github/workflows/ci.yml`) runs both suites and the build on every push to
`main` and on every pull request.

### Themes

`QUIZZY_THEME` selects the design for the browser tests, as it does for Caddy.
The tests read the theme straight from `apps/web/themes/<name>/`, so they need no build.
A name missing from `apps/web/themes/installed.json` stops the run at once.

```bash
QUIZZY_THEME=dhbw pnpm test:browser
```

This runs the whole browser suite in that design, including
`apps/web/test/browser/themes.test.js`: the homepage, the upload preview and the
documentation page from 320 to 1280 px, with no request to another host. The
screenshots go to `phone-layout-<name>/` and `demo-quizzes-<name>/` next to the
default ones; look at the screens your theme changes. CI runs the suite for the
default design and for DHBW.

`pnpm test` includes `apps/web/test/themes.test.js`, which checks every installed theme:
the generated pages keep their scripts, security policies and privacy notices,
and the theme's CSS and pictures contain no scripts and load nothing but its
own two pictures. After `pnpm build`, check what Caddy will serve:

```bash
pnpm --filter @quizzy/web check-build
```

It compares `dist/themes/<name>/` with the sources: the same generated pages
and exactly the theme's three public files. [THEMING.md](../operations/THEMING.md#review-and-test)
lists what to review by hand.

### Extreme values and fuzzing

Everything a student can send (answers of every type, names, room codes,
resume tokens, practice quiz ids, consent) is tried two ways, as part of
`pnpm test`:

- `apps/server/test/extreme-values.test.js` with fixed lists of values at the edges, kept in
  `apps/server/test/extreme-values.js`: NaN, ±0, ±Infinity, the largest and smallest
  doubles, empty and huge strings, lone surrogates, decomposed accents, bidi
  overrides, and JSON of the wrong type. `apps/server/test/robustness.test.js` sends the
  same values over a real socket, as raw frames, since only a raw frame can
  carry `1e999` (which arrives as Infinity).
- `apps/server/test/fuzz.test.js` with values that [fast-check](https://fast-check.dev)
  makes up, checked against what must hold for any of them: estimates against
  exact arithmetic with `BigInt`, the ranking against the distances, short
  answers and names against what the page lets through.

A new field a student controls gets a section in both files.

Quiz files are fuzzed the same way. `apps/server/test/quiz-fuzz.test.js` validates and
renders quizzes that `apps/server/test/quiz-cases.js` makes up or edits from the demos,
in a worker that is stopped after ten seconds. A valid quiz must keep its
answers, an invalid one must get error messages.
`apps/web/test/browser/quiz-fuzz.test.js` plays one fixed quiz with every hard word
and every kind of markup from `quiz-cases.js`, and a drawing far wider than a
phone, live and in practice mode. Long words must wrap, only a drawing or a
code block may scroll sideways, and nothing may scroll vertically.

Routine runs use seed `261218` and 200 cases per property. Intensive runs
pick a fresh seed per test file and add one generated quiz per phone size,
played in both engines and modes. The fixed browser cases still run.
Use the seed printed by the failing file to replay it. For Node properties,
fast-check also prints the reduced input and the path to it.

```bash
FUZZ_RUNS=20000 node --test apps/server/test/fuzz.test.js
FUZZ_SEED=1189991873 node --test apps/server/test/fuzz.test.js
pnpm test:fuzz    # 1,000 cases per property, browser tests on all six phones
FUZZ_SEED=1234 pnpm test:fuzz
```

A failing browser test saves a screenshot in `apps/web/test-results/quiz-fuzz/`. Keep a
small example of every failure as a routine test.

### Coverage

`pnpm test` runs the unit and integration tests of every package with Node's
built-in coverage (`scripts/coverage.js`). It fails unless every line of the server
(`apps/server/src`), of the shared quiz code (`packages/quiz-core/src`), of
`packages/ld-quiz/src/protocol.js`, and of the command-line tools and the practice
helper (`packages/cli/src`) was run. The summary at the end lists the lines
no test reached, and every line that is marked as an exception, with its reason
(see AGENTS.md, "Keep statement coverage at 100 %"). The browser tests do not
count towards it.

```bash
node scripts/coverage.js apps/server/test/rooms.test.js
```

runs only the given test files. It lists what they leave uncovered without
failing. The full report is written to `coverage/lcov.info`,
which editors and `genhtml` can show line by line:

```bash
genhtml coverage/lcov.info -o coverage/html
```

---

## 7. Configuration

Development and production read the same variables. The complete lists are in
DEPLOY.md: Caddy's in [§10c](../operations/DEPLOY.md#10c-create-the-environment-file), the
backend's in [§13](../operations/DEPLOY.md#13-backend-configuration), the practice helper's
in [§11d](../operations/DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional).

---

## 8. Translations

See [language selection](ARCHITECTURE.md#language) for `join.html` and
`practice.html`. To see a page in a language other than your
browser's, append `?lang=de` or `?lang=en`, e.g. `/practice.html?lang=de`.

**Where the texts are.** One resource file per language in
`apps/web/src/locales/` (`en.json`, `de.json`), registered in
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
`locales/index.js`. `pnpm test` (`apps/web/test/i18n.test.js`) then checks every
registered language: the same keys as English, the same placeholders in each
text, every plural form the language needs, every key the pages use, and a
translation for every error code the server sends.

The browser tests run in English (`openPage()` in `apps/web/test/browser/harness.js` sets
`locale: 'en-US'`), whatever the language of the machine running them; a test
that is about another language passes its own `locale`.
