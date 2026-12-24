# Instructions for coding agents

Quizzy is a live quiz system for lectures: an embeddable `<ld-quiz>` web
component, a Node backend, and the pages served alongside it. Start with
[README.md](README.md) (features, the quiz JSON format),
[DEVELOPMENT.md](docs/development/DEVELOPMENT.md) (running and testing locally) and
[ARCHITECTURE.md](docs/development/ARCHITECTURE.md) (which file is served by whom, and why).

## Keep the documentation for quiz authors current

Quiz authors, mostly lecturers and often not technical, learn everything from
two files:

- [`apps/web/src/documentation.html`](apps/web/src/documentation.html),
  the documentation page, served at `/documentation.html`. It also hosts the
  authoring tools.
- [`apps/web/src/quizzy-system-prompt.md`](apps/web/src/quizzy-system-prompt.md),
  the instructions lecturers give an AI that writes quizzes for them, served at
  `/quizzy-system-prompt.md`.

**Whenever a change adds, removes or changes anything a quiz author can see or
use, update both files, and the README's "Quiz JSON Format", in the same
change.** This covers:

- question types;
- quiz and question properties, and their defaults;
- validation rules and limits;
- scoring;
- rendering (HTML, math, code, SVG) and the sanitizer;
- the authoring tools and their messages;
- settings that affect privacy (what is recorded, what participants see);
- how a quiz is embedded or encrypted.

Then run `pnpm test`. `apps/web/test/documentation.test.js` runs every
example in both files through the validator and the render pipeline, and checks
the page's links and the element ids the tools need.

Rules for the documentation page:

- **English only, plain language.** Avoid jargon. Explain a technical term once,
  or leave it out. Keep it brief.
- **Examples are plain JSON** in
  `<script type="application/json" class="snippet" data-kind="quiz|question|fragment">`
  blocks. `js/documentation.js` renders them; never write an example as escaped
  HTML.
- **No inline styles or scripts.** The page's CSP is strict (`connect-src
  'none'`), because the tools on it handle the lecturer's password.
- **Privacy has its own section.** Do not mix privacy remarks into the other
  sections.
- **Embedding in slides is described generically**, not for a particular slide
  tool.

## Keep the demo page current

[`apps/web/src/demo.html`](apps/web/src/demo.html), served at
`/demo.html`, shows what Quizzy can do with complete quizzes that visitors run
as presenter and as student. The quizzes are the files in
[`apps/web/demo-quizzes/`](apps/web/demo-quizzes/), served at `/demo-quizzes/`; `js/demo.js`
loads each into its section.

**Whenever a change adds or changes a major feature (a question type or a
variant of one, a quiz setting, a way of running a quiz, a kind of content),
show it in a demo quiz and in the page's overview table, in the same change.**
Keep to these rules:

- **Every way of running a live quiz has a demo**: the default settings, a check
  during a lecture, the same with named results, bonus points, a lecturer-driven
  exam and a student-driven exam (the settings are those of the usage scenarios on
  the documentation page). Each of
  these quizzes has a question of every type. A variant of a type (estimation
  with or without `bands`, the ways of matching a short answer) may get
  questions of its own.
- **At most 8 questions per quiz.** Fewer is better.
- **The first demo is a simple quiz**: default settings, plain text, not
  encrypted.
- **The bonus-points demo and both exam demos are encrypted** with the password the
  page gives, `test123`. Encrypt them again after every change to their JSON
  file. Pass both the JSON path and the corresponding encrypted output path.
  For example, for the bonus-points demo run

  ```bash
  QUIZ_PASSWORD=test123 node packages/cli/src/encrypt-quiz.js \
    apps/web/demo-quizzes/internet-bonus-quiz.en.json \
    apps/web/demo-quizzes/internet-bonus-quiz.en.encrypted.txt
  ```

- **Math, code and pictures (SVG) each appear in a question and in answer
  options** of some demo.
- **Every fact is correct.** Check each one against a reliable source, and run
  every piece of code a question shows or asks about.
- **A quiz an AI wrote says so**: its `author` names the concrete AI (model and
  maker), and its section on the page carries a tag naming the same AI
  (`data-ai`).
- **Every demo can be downloaded unencrypted**, from a link in its section.
- **Every question fits a 360 px phone**: no picture wider than the limits on
  the documentation page, no line of code that needs scrolling.
- **Practice mode gets no demo**, only a short paragraph that links to
  `/practice.html`. There is no upload box (the home page has one), and no
  preset presenter name: the same name and the same public quiz lead into the
  same room, so every visitor types their own.

Then run `pnpm test` and `pnpm test:browser`.
`apps/web/test/demo-page.test.js` checks these rules, and the overview
table against the quiz files. `apps/web/test/browser/demo-page.test.js`
opens every demo in the page and plays each quiz on a phone; look at the
screenshots of the questions you changed, in
`apps/web/test-results/demo-quizzes/`.

## Keep statement coverage at 100 %

`pnpm test` measures coverage and fails unless every line of
`apps/server/src`, `packages/quiz-core/src`, `packages/cli/src` (the command-line
tools) and `packages/ld-quiz/src/protocol.js` is run by some test. The
pages and the rest of the component are not part of this check. At the end, it
prints each line no test reached as `file:lines`, and a file no test loads at
all as "never loaded".

- **Every new line gets a test.** Most failure paths can be reached by
  configuring `createQuizServer()` (limits, intervals, an injected
  `roomManager` or `prepareQuiz`), by mocking with `t.mock`, or by running a
  file as a child process (`apps/server/test/server-process.test.js`,
  `packages/cli/test/cli-tools.test.js`).
- **Exceptions are for crude failure cases only**: a race no test can time, a
  broken installation, a catch that only a bug elsewhere reaches. Mark one with
  Node's directive. The line directly above it gives the reason:

  ```js
  // coverage: flush() reports its own errors; this only catches a bug in it
  /* node:coverage ignore next 3 */
  ```

  The check fails if the reason is missing, and lists every exception on
  every run. Put the two lines where the code still runs (at the end of a
  `try` block, never after a `return`): Node counts comments in code that
  never runs as uncovered lines.
- **Delete dead code** instead of marking it.
- **Never weaken the check** (its file list, its threshold, the directive
  rule in `scripts/coverage.js`) without asking first.

## Check the student pages on phones

Students use `join.html` and `practice.html` on their phones.
`pnpm test:browser` checks every screen of both, on six phone sizes, in Chromium
and WebKit (see DEVELOPMENT.md, "Phone layout").

- **A new screen or state on a student page gets a step** in the walkthroughs
  in `apps/web/test/browser/phone-layout.js`.
- **After changing a student page's markup or CSS, look at the screenshots** of
  the screens you changed, in `apps/web/test-results/phone-layout/`:
  for awkward line breaks, poor contrast, or anything else no rule catches.
- **Fix a failing rule rather than adding an exception.** Add one only for a
  departure that is intended, with its reason, and only after asking.

