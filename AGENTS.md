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
