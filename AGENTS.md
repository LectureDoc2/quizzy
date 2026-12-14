# Instructions for coding agents

Quizzy is a live quiz system for lectures: an embeddable `<ld-quiz>` web
component, a Node backend, and the pages served alongside it. Start with
[README.md](README.md) (features, the quiz JSON format),
[DEVELOPMENT.md](DEVELOPMENT.md) (running and testing locally) and
[ARCHITECTURE.md](ARCHITECTURE.md) (which file is served by whom, and why).

## Keep the documentation for quiz authors current

Quiz authors, mostly lecturers and often not technical, learn everything from
two files:

- [`packages/server/web/documentation.html`](packages/server/web/documentation.html),
  the documentation page, served at `/documentation.html`. It also hosts the
  authoring tools.
- [`packages/server/web/quizzy-system-prompt.md`](packages/server/web/quizzy-system-prompt.md),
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

Then run `pnpm test`. `packages/server/test/documentation.test.js` runs every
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

## Keep statement coverage at 100 %

`pnpm test` measures coverage and fails unless every line of
`packages/server/src`, `packages/ld-quiz/src/protocol.js`,
`tools/validate-quiz.js` and `tools/encrypt-quiz.js` is run by some test. The
pages and the rest of the component are not part of this check. At the end, it
prints each line no test reached as `file:lines`, and a file no test loads at
all as "never loaded".

- **Every new line gets a test.** Most failure paths can be reached by
  configuring `createQuizServer()` (limits, intervals, an injected
  `roomManager` or `prepareQuiz`), by mocking with `t.mock`, or by running a
  file as a child process (`test/server-process.test.js`,
  `test/cli-tools.test.js`).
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
  rule in `packages/server/test/coverage.js`) without asking first.

## Check the student pages on phones

Students use `join.html` and `practice.html` on their phones.
`pnpm test:browser` checks every screen of both, on six phone sizes, in Chromium
and WebKit (see DEVELOPMENT.md, "Phone layout").

- **A new screen or state on a student page gets a step** in the walkthroughs
  in `packages/server/test/browser/phone-layout.js`.
- **After changing a student page's markup or CSS, look at the screenshots** of
  the screens you changed, in `packages/server/test-results/phone-layout/`:
  for awkward line breaks, poor contrast, or anything else no rule catches.
- **Fix a failing rule rather than adding an exception.** Add one only for a
  departure that is intended, with its reason, and only after asking.

