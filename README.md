# ld-quiz

Run live quizzes in a browser or embed `<ld-quiz>` in an HTML presentation.
Students join by QR code or link. To try both roles, open `/demo.html` on
your Quizzy server. See [Quick Start](#quick-start) to run your own quiz.

## Features

- Control questions from a separate window. Students can reconnect and
  revise an answer until the question closes. The last submission counts.
- Include formulas, highlighted code and SVG in questions and options.
- [Choose what students see and what the CSV records](#quiz-json-format).
- Run [student-driven exams](#student-driven-exams): every student works alone,
  in an order of their own, within one time limit.
- Offer [self-study quizzes](#practice-mode) without a presenter.

## Supported Question Types

| Type | How to score |
|---|---|
| Multiple choice | Select exactly the correct options for 100 points. |
| Short answer | Match an accepted term for 100 points. While results are open, the presenter can accept or undo a group of matching answers. |
| Ordering | Put all items in the correct order for 100 points. Drag the handle or use the arrow buttons. |
| Estimation | The three closest places earn 100, 50 and 25 points. Two tied for first each get 100 and the next gets 25. |

In practice, estimates within 10%, 25% and 50% earn 100, 50 and 25 points
respectively. Custom [`bands`](#quiz-json-format) replace both scoring rules.

## Student-Driven Exams

In a live quiz the lecturer moves everybody from question to question; with
`"recordResults": "all"` and `"leaderboard": "none"`, that is what the
documentation calls a *lecturer-driven exam*. In a **student-driven exam**
(`"mode": "exam"`) the lecturer only starts it. Then every student gets the
questions one at a time, in a random order of their own, moves on when ready, and
cannot go back. `examMinutes` limits the exam as a whole.

- **Before the start** students join under unique names. An exam has up to 1,000 seats, including students who leave after it starts. **After it**, the
  lecturer has to let everybody in, including a student who continues on
  another device.
- **A student's exam ends** when they end it, when the time is up, or when the
  lecturer ends or removes it. After that, no answer changes.
- **The lecturer can extend the time**, for one student or for everybody, up to
  600 minutes in total.
- **Nothing about right or wrong leaves the server before every exam has ended**:
  not to students, and not to the control window. Then students see their score
  and, with `"showCorrectAnswers": true`, their answers and the correct ones. Whoever
  has pressed *Leave* gets neither.
- **Afterwards** the lecturer can accept short answers that counted as wrong. Scores,
  results file and the students' results follow.
- The exam lives **in the server's memory only**: a restart loses it. See
  [UPDATE.md](docs/operations/UPDATE.md) and
  [SECURITY_ARCHITECTURE.md](docs/development/SECURITY_ARCHITECTURE.md).

The design and its reasons are in [EXAM-MODE.md](docs/decisions/EXAM-MODE.md).

## Practice Mode

Students choose a quiz by category at `/practice.html`. No name or room code
is needed. Each question closes on submission or timeout. Students can skip
the results countdown. The quiz ends with their score. Set
`"showCorrectAnswers": true` to include solutions after each question.

The catalog is a JSON file on the server; `PRACTICE_CATALOG` says where
(default: `quizzes/practice.json` in the checkout, which Quizzy does not come with).
Without one, practice mode is off. The quizzes of our own server are in
[quizzy-practice](https://github.com/LectureDoc2/quizzy-practice).

```json
{
  "resultsSeconds": 120,
  "quizzes": [
    { "id": "analysis", "category": "Mathematics",
      "file": "mathematics/analysis-quiz.de.json",
      "description": "Funktionen, Differential- und Integralrechnung." },
    { "id": "tor", "category": "IT Security",
      "file": "it_security/tor-quiz.en.json" }
  ]
}
```

- `id` — appears in the link (`join.html?practice=<id>`); lowercase letters,
  digits and hyphens, 1–64 characters in all.
- `category` — optional, up to 100 characters; quizzes without one are listed under "Other", last.
  Categories appear in the order of their first quiz in the file.
- `file` — a plain (unencrypted) quiz JSON file, relative to the catalog and
  inside its directory, at most 1 MB; subdirectories are fine. The Git publisher rejects
  symbolic links. A local catalog can use them only within its directory.
- `description` — optional, up to 500 characters, shown under the title.
- `lecturer`, `lecture`, `unit`, `keywords`, `language` — optional; see
  [finding a quiz](#finding-a-quiz).
- `defaults` — optional; an object with the `category`, `lecturer`, `lecture` or
  `language` of every quiz in this file that does not state its own (`null` in an
  entry means: none).
- `include` — optional; further catalog files, one per directory. See
  [several authors](#several-authors).
- `resultsSeconds` — how long each results screen stays up (default 120, at
  most 600). The countdown restarts on reconnection.

A catalog can list 500 quizzes across up to 100 included catalogs. Loading allows
32 MiB of source (including repeated reads), 64 MiB of rendered quiz JSON and
two minutes of preparation, checked after each render. Automatic updates keep
the working catalog on errors or an empty result. On manual loading, an entry
that fails is skipped and logged. List only quizzes meant for practice: students
can replay a quiz as often as they like, and with a right/wrong verdict after each
answer a determined one can work out the multiple-choice answers by trial.
Changing the catalog on a running server is described in
[UPDATE.md §3](docs/operations/UPDATE.md#3-changing-the-practice-quizzes).

### Finding a quiz

Students search the title, description, category, unit, lectures, lecturers,
keywords and displayed language name. A lecture, lecturer or language filter
appears when there are multiple values or only some quizzes give a value.

```json
{ "id": "java-arrays", "file": "java-arrays-quiz.de.json",
  "category": "Programming",
  "lecturer": "Prof. Dr. Jane Doe",
  "lecture": ["Programmierung 1", "Programmierung 2"],
  "unit": "Felder (Arrays)",
  "keywords": ["Java", "Schleifen"],
  "language": "de" }
```

| Property | Value |
|---|---|
| `lecturer` | Title, forename, surname; at most 100 characters. A list for several, at most 10 |
| `lecture` | The official name, at most 150 characters. A list if the quiz belongs to several lectures, at most 10 |
| `unit` | The part of the lecture, at most 150 characters |
| `keywords` | A list of at most 20, each at most 50 characters |
| `language` | Two lowercase letters for the quiz's language, such as `en` or `de` |

The backend skips invalid entries on startup or manual reload. The repository
check rejects invalid entries and unknown properties. Different spellings of
one category, lecturer or lecture produce a warning.

The choices are part of the address, so a course page can link to the quizzes of
one lecture: `/practice.html?lecture=Programmierung+1`. `lecturer` and `language`
work the same way. A link to the only named lecturer also filters out quizzes
without a lecturer. The search text is never put there.

### Several authors

So that several people can add quizzes without editing the same file, the main
catalog can include one catalog per directory:

```json
{
  "resultsSeconds": 120,
  "include": ["it_security/catalog.json", "mathematics/catalog.json"]
}
```

Each of these is a JSON object with a `quizzes` list, and optionally `defaults`, as above. Its `file`
paths are relative to its own directory and stay inside it. It cannot include
others or set `resultsSeconds`. An `id` must be unique across all of them. The
main catalog may still list `quizzes` itself; they come first, then the included
ones in the given order. A broken include prevents automatic publication.

Check a whole directory, with `practice.json` in it, before publishing it:

```bash
pnpm validate-practice path/to/directory
```

The Git publisher runs this same check before switching releases. It is
stricter than directly loading a local catalog. An empty catalog, an exam
(`"mode": "exam"`) or a quiz with a `secret` fails the check.

- **Information without effect fails the check**: a JSON file that no catalog lists, an
  unknown or misspelt property, in a catalog or in a quiz, and a property given twice.
- **Missing information is a warning**: an entry without `category`, `description`,
  `lecturer`, `lecture`, `unit` (when a lecture is given), `keywords` or `language`, and a quiz without `title` or
  `showCorrectAnswers`. Write `null` in the entry, or `"showCorrectAnswers": false` in the
  quiz, if that is intended.
- Question design advice is a warning. A missing `secret` is expected here,
  even though the single-file checker warns about it.

In a GitHub workflow, the findings are shown next to the files of the pull request.

The repository check allows up to 1,000 non-executable, ordinary JSON files
of at most 1 MiB each and 32 MiB together. Paths are limited to 200 characters.
Use unaccented letters, digits, `-`, `_` and `.` in each name. Hidden files,
hidden directories and files without a `.json` extension are ignored.

Such a directory can be a git repository of its own that authors change through pull
requests. A helper then keeps the server up to date; see
[DEPLOY.md §11d](docs/operations/DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional).

### Usage statistics

Set `PRACTICE_STATS_DIR` to a directory, and the server keeps anonymous daily
totals of how the practice quizzes are used. They hold no personal data:
nothing about who played, and no time finer than the day. See
[deployment notes](docs/operations/DEPLOY.md#13a-data-protection). After each day the server appends one row per quiz or question to two CSV files.

- `practice-games.csv`: `date,quiz,title,started,finished,abandoned,score_0_25,score_25_50,score_50_75,score_75_100`.
  Abandoned games are those whose student left and did not come back in time.
  The score columns count finished games by their share of the maximum score;
  the lower bound is inclusive, and 100 % falls in the last band.
- `practice-questions.csv`: `date,quiz,question,text,shown,answered,correct`.
  `question` is the position in the quiz, and `text` the beginning of its
  wording. A question edited during the day gets a row of its own.

The day in progress is kept in `practice-stats-pending.json` and saved every
five minutes and on shutdown. Days follow the server's time zone. The files are
UTF-8 CSV with comma separators; LibreOffice and Excel open them directly.

## Project Structure

A pnpm workspace. What is deployed lives in `apps/`, what is shared or published
in `packages/`:

```
apps/
  server/        @quizzy/server: the API server (HTTP API and WebSocket)
  web/           @quizzy/web: the site Caddy serves — pages, scripts and
                 styles (src/), vendored KaTeX and highlight.js files
                 (vendor/), themes, demo quizzes, and build.js, which
                 assembles everything in dist/
packages/
  ld-quiz/       @lecturedoc2/quizzy: the <ld-quiz> component, published on npm
  quiz-core/     @quizzy/core: the quiz logic shared by the server, the pages
                 and the tools (validation, advice, encryption, short answers)
  cli/           @quizzy/cli: the command-line tools for quiz authors
                 (pnpm validate, pnpm validate-practice, pnpm encrypt),
                 and the helper that follows a practice repository
                 (pnpm practice-sync)
deploy/caddy/    the Caddyfile and its TLS snippets
docs/            operations, development, and design notes and decisions
scripts/         repository scripts (the coverage gate of `pnpm test`)
```

See the [build and URL map](docs/development/ARCHITECTURE.md#which-files-belong-to-which-part)
for how source files become the site in `dist/`.

## Documentation

| Document | What it covers |
|---|---|
| [`/documentation.html`](apps/web/src/documentation.html) | For quiz authors, in plain language: creating a quiz with an AI, the question types, math, code and pictures, checking and encrypting, privacy. Served by every Quizzy server, together with [`/quizzy-system-prompt.md`](apps/web/src/quizzy-system-prompt.md), the instructions lecturers hand to an AI |
| [`/demo.html`](apps/web/src/demo.html) | A complete quiz for each way of running a live quiz, to try as presenter and as student, and to download |
| [THEMING.md](docs/operations/THEMING.md) | Selecting, adapting and testing the site design, with DHBW as the example |
| [DEVELOPMENT.md](docs/development/DEVELOPMENT.md) | Running and testing Quizzy on your own machine |
| [DEPLOY.md](docs/operations/DEPLOY.md) | Installing a production server, and the reference of all Caddy and backend settings |
| [UPDATE.md](docs/operations/UPDATE.md) | Keeping a production server up to date |
| [ARCHITECTURE.md](docs/development/ARCHITECTURE.md) | How the parts fit together: which file is served by whom, why there is a build step, service discovery, a round of play, practice games |
| [SECURITY_ARCHITECTURE.md](docs/development/SECURITY_ARCHITECTURE.md) | What is protected against whom: trust boundaries, tokens, the render sandbox, deployment hardening, supply chain, known gaps |
| [packages/ld-quiz/README.md](packages/ld-quiz/README.md) | Embedding the `<ld-quiz>` component: as an npm package or a hosted script, its attributes, and what it asks of the host page |
| [QUIZ-MARKDOWN.md](docs/decisions/QUIZ-MARKDOWN.md) | Proposed authoring format. Quizzy currently reads JSON. |
| [PUBLISH.md](docs/development/PUBLISH.md) | Releasing the npm package |
| [EXAM-MODE.md](docs/decisions/EXAM-MODE.md) | Decision record: how student-driven exams work, and the reasons for it |
| [PRESENTER-TOKEN.md](docs/decisions/PRESENTER-TOKEN.md), [PARTICIPANT-REATTACH.md](docs/decisions/PARTICIPANT-REATTACH.md), [LECTUREDOC2-BUILD-STEP.md](docs/decisions/LECTUREDOC2-BUILD-STEP.md) | Design notes and decision records |

## Quick Start

### 1. Run a Quizzy Server

Locally, follow [DEVELOPMENT.md](docs/development/DEVELOPMENT.md) §2–§3: install, build, and start
the backend and Caddy. For a production server, follow [DEPLOY.md](docs/operations/DEPLOY.md).

### 2. Create a Quiz

Write the quiz as a JSON file in the format described under
[Quiz JSON Format](#quiz-json-format), or have an AI write it:
**`https://<host>/documentation.html`** walks lecturers through both, and
`/quizzy-system-prompt.md` is the instruction file to give the AI.

### 3. Validate and Encrypt the Quiz

Use `/documentation.html#tools` on your Quizzy server to check a quiz,
prepare code or formulas, and, for live quizzes and exams, generate a
secret and encrypt the file locally. For self-study, ignore the single-file
checker's missing secret warning and use the [practice check](#several-authors).
For the command line, run

```bash
pnpm validate quizzes/my-quiz.json
pnpm encrypt quizzes/my-quiz.json quizzes/my-quiz-encrypted.txt
```

Set `QUIZ_PASSWORD` in the environment before running `pnpm encrypt`. A password passed
as a third argument can appear in shell history and process listings.

Validation checks the quiz structure. It also warns about weak secrets,
misspelt or repeated properties, formatting and question design. Use `pnpm validate --strict` to fail on
warnings. The server still checks message size and renders the quiz when creating a room.

### 4. Embed the Quiz

Put an `<ld-quiz>` element into the deck and load the component, either from npm
or as a script hosted by the Quizzy server.
[packages/ld-quiz/README.md](packages/ld-quiz/README.md) describes both ways, the
attributes — encrypted or plain quiz, `server-url`, `presenter-name` — and what the
component asks of the host page.

### 5. Run the Quiz

1. Choose a JSON file on the home page or open your slides.
2. Enter a presenter name (at least four characters) and, for an encrypted
   quiz, the password. Select **Start Quiz**.
3. Show the QR code or join link. If the pop-up was blocked, select
   **Open Control Window**.
4. Run questions from the control window. Download the CSV when the quiz ends.

Reopen the same unfinished quiz with the same name to resume it. See
[room lifetimes](apps/web/src/documentation.html#running) before
scheduling a session.

## Quiz JSON Format

The same quiz runs under every design. Set the interface colors, fonts and
branding in the [site theme](docs/operations/THEMING.md) or slide deck, outside the quiz JSON.

```json
{
  "title": "Quiz Title",
  "recordResults": "named",
  "leaderboard": "complete",
  "showCorrectAnswers": false,
  "questions": [
    {
      "type": "multiple-choice",
      "text": "Question text with optional \\( LaTeX \\) math",
      "options": ["Option A", "Option B", "Option C"],
      "correctIndices": [0],
      "timeLimit": 30
    },
    {
      "type": "estimation",
      "text": "Question text",
      "correctAnswer": 42.0,
      "timeLimit": 45
    },
    {
      "type": "short-answer",
      "text": "Same name, different parameter lists: what is this called?",
      "acceptedAnswers": ["Overloading [of Methods]", "Method Overloading",
                          "Überladen [von Methoden]", "Methodenüberladung"],
      "timeLimit": 40
    },
    {
      "type": "ordering",
      "text": "Order the data types by value range (ascending).",
      "options": ["<code>byte</code>", "<code>long</code>", "<code>float</code>"],
      "timeLimit": 30
    }
  ]
}
```

- `questions`: 1–200 questions. An optional `title` can have up to 500 characters.
- `secret`: Omit this from practice quizzes. The practice repository check rejects it.
  For a live quiz, generate a fresh random string in the authoring tools. It helps
  prevent students from reconstructing the [presenter token](docs/decisions/PRESENTER-TOKEN.md).
  Encrypt the quiz before distributing slides.
- `text`: Question text, at most 20,000 characters. Rendered as HTML, and
  preprocessed on the server for KaTeX math (`\(...\)`, `\[...\]`, `$...$`,
  `$$...$$`) and for fenced code blocks — see [Code blocks](#code-blocks) below.
  Scripts, styles, forms, frames, event handlers (`onclick=`) and `javascript:`
  links are removed, and so are comments. A `<` that does not start a complete
  tag is shown as text, with a warning; write `&lt;` for a literal `<`. Within a
  formula, `<` and `&lt;` both work.
  Practice quizzes are stricter. Links keep their text but cannot be opened, and
  `<img>` is removed. Formatting, math, code and inline SVG work, in colour:
  `<span style='color: #b00020'>red</span>`, `fill='teal'`. An SVG may refer to
  its own arrowheads, gradients, patterns, masks and clip paths with
  `url(#id)`; every other `url(...)` is removed. An inline style keeps colours,
  `text-align`, `font-style`, `font-weight`, `text-decoration` and how lines and
  areas are drawn, such as `stroke-width` and `opacity`. The rest of it is
  removed, such as positions and sizes.
- `options`: Array of 2–26 strings (for multiple-choice), or for ordering 2–10
  distinct strings **in the correct order** — participants get them shuffled.
  Each at most 5,000 characters, rendered as HTML like `text`.
  Omit `options` for estimation and short-answer questions.
- `mode`: Optional; `"live"` (default) or `"exam"` for a [student-driven exam](#student-driven-exams).
  Any other value is an error. In an exam
  - `examMinutes` is required: a whole number from 1 to 480, the time for the whole exam.
    An error in a live quiz;
  - `recordResults` is `"all"` and `leaderboard` is `"none"`. Leave them out; any other value is an error;
  - `showCorrectAnswers` decides whether students see the correct answers once everybody has finished;
  - a question must not have a `timeLimit` other than 0;
  - every multiple-choice question needs `"randomOrder": true` and at least one correct option;
  - every estimation question needs `bands`.

  The authoring check warns about a multiple-choice question with more than 5 options, one whose
  4 options are all correct, and one with 5 options unless 2 or 3 are correct, because all points
  or none is then hard to defend. It also warns if the questions can be put in fewer than 120 orders.
- `number` and `after`: Optional, only in an exam. `number` is a whole number from 1 to 9,999, unique in
  the quiz. `after` names the `number` of a question that has to come earlier, or an array of several.
  Everything else about the order stays random. An unknown number and a circle are errors. Students
  are never sent either of them.
- `randomOrder`: Optional, for multiple-choice: `true` or `false` (default).
  `true` shuffles options independently for each participant and keeps that
  order on rejoin. With four distinct options, a given pair has a 1 in 24
  chance of seeing the same order. Leave it out where the order
  carries meaning (`1`, `2`, `4`, `8`; "all of the above"). An error on any
  other type; ordering items are always shuffled.
- Inline SVG drawings may appear in `text` and in `options` (so participants can
  pick or order pictures), not in `acceptedAnswers`. A drawing is rendered at
  its specified `width` and `height`. On the student page, long words wrap and
  a wide drawing scrolls sideways within its question or option. The rest of
  the page stays in place. Keep drawings small enough to see at a glance.
  On a 360 px wide phone the space is about 290 px in `text`, 260 px in a
  multiple-choice option and 140 px in an ordering option (measured on the join
  page). A drawing counts toward the length of its field, and the complete
  `create_room` message must fit in 1 MiB. In the results CSV a drawing is written
  as `[picture: <aria-label>]` (an `<img>`: its `alt`), or `[picture]` without a
  description; a formula as its LaTeX source, `$…$`.
- `correctIndices`: Array of zero-based indices of correct options (for multiple-choice), in the order as written. Single-answer questions use a one-element array, e.g. `[0]`. Multi-select questions use multiple indices, e.g. `[0, 2]`.
- `correctAnswer`: Numeric value (for estimation)
- `bands`: Optional, for estimation; required when `recordResults` is `"all"` and in an exam. 1–5 objects
  `{ "within": 5, "points": 100 }`: an estimate at most `within` percent off `correctAnswer` scores
  `points`, and the first band it fits in counts. `within` is a percentage from 0.001 to 1000
  with at most three decimals, and rises from band to band; `points` are whole numbers from 0 to 100 that never rise, and the first band
  gives 100, as a right answer to any other question does. Not allowed with a
  `correctAnswer` of 0. They replace the ranking in a live quiz and the default bands in practice
  mode; the CSV export counts the estimates per band, rather than those within 10 % of
  `correctAnswer`. Students may type a decimal point or a decimal comma, and enter a minus
  with a ± button (phone number pads have none).
- `acceptedAnswers`: Array of 1–50 strings (for short-answer), each at most 200
  characters of plain text — not HTML, not math. A part in square brackets is
  optional: `"Overloading [of Methods]"` accepts "Overloading" and "Overloading
  of Methods". At most 4 optional parts per answer, 256 spellings per question;
  brackets cannot be nested. Write `\[` and `\]` for literal brackets (in JSON:
  `"int\\[\\]"`). `[ ]` is an optional space: `"Methoden[ ]überladung"` accepts
  "Methodenüberladung" and "Methoden überladung". It must stand between two
  characters that are not spaces; anywhere else it would change nothing and is
  an error, since it is likelier meant as literal brackets (`"int\\[ \\]"`). Shown
  to participants left out. Each `[ ]` doubles the spellings; the authoring
  check warns from four in one answer on.
- `match`: Optional, for short-answer: how an answer is compared with the
  accepted ones.
  - `"fuzzy"` (default): ignores case, quotes and diacritics, treats hyphens,
    underscores and slashes like a space, treats `ue` like `ü`, and forgives
    one typo in a term of eight characters or more.
  - `"strict"`: the same without the typo, for terms that differ from a wrong
    answer by a single letter (`"break"`, `"12"`).
  - `"exact"`: only spacing may differ; case, hyphens, slashes and quotes
    count. For answers made of symbols (`"//"`, `"/*"`) — which the other modes
    reduce to nothing, or to something else — and for answers whose case
    matters (`"hashCode"`).

  Every mode first undoes what keyboards substitute on their own: typographic
  quotes and dashes (iOS and macOS "smart punctuation"), `…`, and no-break or
  zero-width spaces. Then leading and trailing spaces are dropped and runs of
  spaces collapse to one; a space between two characters is kept, so `"div >
  span"` does not accept `div>span`, nor `"Copy-Konstruktor"` `CopyKonstruktor`
  (except as fuzzy's one typo), unless `ignoreSpacesAround` lists `>` or the
  answer is written `"div[ ]>[ ]span"`.
- `ignoreSpacesAround`: Optional, for short-answer: the symbols around which a
  space does not count, in one string (`">"`, `"[]=+"`). With `">"`, `"div >
  span"` also accepts `div>span`, `div >span` and `div> span`; other symbols
  are not affected, so `"ls -l"` still rejects `ls-l`. Applied to the accepted
  answers and the input alike, so nothing is expanded. At most 32 symbols; no
  letters, digits or spaces. Participants are never sent the list. For code and
  formulas; `[ ]` suits one or two places and compound words.
- `timeLimit`: 0–3,600 seconds. Omit it or use 0 for no timer. A question
  also closes once everyone connected has answered, or when the presenter ends it.
  Leave it out in a student-driven exam, where a value above 0 is an error.
  When a live question closes, phones disable Submit and Resubmit, and the control
  window disables End Question. Before scoring, the server allows 750 ms by
  default for answers still on the way. The last valid answer received before the
  cutoff counts. The server setting
  [`ANSWER_GRACE_PERIOD_MS`](docs/operations/DEPLOY.md#13d-grace-period-for-live-answers)
  controls this delay for all live quizzes, including lecturer-driven exams.
  Practice and student-driven exams have no such wait.
  When the presenter selects **Next Question** from the results, the button
  stays disabled until the next question starts, even if the scores change.
- `hint` and `comment` are optional question notes. Quizzy does not display
  hints yet. Top-level `description` and `author` document the quiz file.
- Unknown fields are generally ignored. The validator rejects the obsolete
  `recordNamedResults` and incorrect capitalization of `mode`, `examMinutes`,
  `recordResults`, `leaderboard` and `showCorrectAnswers`. The practice repository
  also rejects unknown properties and repeated keys.
- `recordResults`: Optional; what the results CSV says about individual participants. Has no effect
  in practice mode.
  - `"none"` (default): nothing; the CSV is an anonymous per-question summary.
  - `"named"`: the join page offers an **unticked, optional** checkbox by which a participant agrees
    that their name and final score appear in the results CSV. Participants can see their choice
    throughout the quiz and change it until the quiz ends. The CSV then gets a section listing name
    and final score of those who agreed, and nobody else; answers to individual questions are not
    included.
  - `"all"`: for **graded quizzes**. The name (or matriculation number) and every answer of every
    participant are recorded, with the points each answer scored. Nobody is asked: the join page
    says so above the name field, before anybody joins, and keeps saying it during the quiz. The CSV
    gets a section with one row per participant. In this mode
    - a **name can be used only once**: a second participant with the same name (case and spacing
      aside) is refused. The name stays taken for the whole quiz, also while its participant is
      disconnected. Somebody who cannot get back in under their name — a dead phone, a closed tab —
      asks the lecturer for help. In a running student-driven exam, approve a
      device transfer to continue the same attempt. In a live quiz the lecturer
      removes the old entry in the control view's participant list; that
      frees the name, and what the entry answered so far stays in the CSV, marked as removed;
    - a participant who leaves stays in the results, however long ago they left;
    - every estimation question needs `bands`: ranked by its place among everybody's estimates,
      an estimate's points would depend on the other participants.

  The server holds results in memory until the room expires. Download the
  CSV when the quiz ends.

- `leaderboard`: Optional; what a **participant** is told about how everybody stands. The live quiz
  control view shows the leaderboard. Student-driven exams use `"none"`.
  This setting has no effect in practice mode.
  - `"complete"` (default): the leaderboard, with names and scores.
  - `"rank-only"`: their own score and place, and how many take part. Nobody else's name or score
    is sent to them. Equal scores share a place.
  - `"none"`: their own score only. For small groups, where a place already says how the others did.

  In live quizzes participants see how their own answers were judged.
  Student-driven exams show only the final score unless `showCorrectAnswers` is true. Note that the verdict on a live
  estimation question without `bands` includes the estimate’s rank in every mode.
- `showCorrectAnswers`: Optional, `true` or `false` (default `false`). When `true`, a participant's
  results screen also shows the correct answer to the question that just closed: the correct
  options, the correct number, the accepted answers (optional parts written out), or the correct
  order. It is only ever sent once the question has closed. Also applies in practice mode.
  In an exam, it adds a review of every question to the results, once everybody has finished.

### Code blocks

Code in a question or an option is written as a Markdown fence, and highlighted
on the server before anything is sent to a participant:

```json
{
  "type": "multiple-choice",
  "text": "What does this print?\n```java\nSystem.out.println(1 / 2);\n```",
  "options": ["0", "0.5", "It does not compile"],
  "correctIndices": [0]
}
```

Supported languages, by the name you write after the opening fence:

| Language | Write | Also accepted |
|---|---|---|
| Bash / shell | `bash` | `sh`, `shell`, `zsh`, `console` |
| C | `c` | `h` |
| C++ | `cpp` | `c++`, `cxx`, `cc`, `hpp` |
| CSS | `css` | |
| Go | `go` | `golang` |
| HTML / XML | `html` | `xml`, `xhtml`, `svg` |
| Java | `java` | |
| JavaScript | `javascript` | `js`, `mjs`, `jsx`, `node` |
| JSON | `json` | `jsonc` |
| Markdown | `markdown` | `md` |
| Python | `python` | `py`, `python3` |
| Rust | `rust` | `rs` |
| TypeScript | `typescript` | `ts`, `tsx` |
| YAML | `yaml` | `yml` |

HTML and XML share one grammar; `html` is an alias of `xml`, not a separate
language.

Writing the escapes by hand is tedious; "Prepare source code" in the tools
section of `/documentation.html` turns pasted code into the finished string
(fence, language, `\n`, `\t`, `\"`, `\\`) and reads a code block back out of an
existing quiz text.

Three rules are worth knowing before a lecture rather than during one:

- **The opening fence must start a line.** A ``` inside a sentence is a
  backtick, not the start of a code block.
- **The language is never guessed.** A fence with no language — or with
  `text`/`plain` — is shown as unhighlighted code. An *unrecognised* language is
  also shown unhighlighted, and the presenter is told which one it was. Nothing
  is ever dropped.
- **A longer fence carries a shorter one**, so a Markdown example containing a
  three-backtick block is written with four backticks.

Code is escaped before anything else looks at it, so a sample containing
`<script>`, an `onclick=` attribute or a `$` is shown as written — the markup
safety net and the math renderer both leave code blocks alone. See
`apps/server/src/code-renderer.js` for the ordering and why it matters.

### Stylesheets for math and code

Math formulas and code blocks are both rendered to HTML **on the server**, before
anything is sent to a client. Neither KaTeX nor highlight.js is shipped to a
participant's browser; each needs only a stylesheet to display the result.

The `<ld-quiz>` component links both stylesheets itself, from the paths
`/api/config` reports (see [Service discovery](#service-discovery)). A standalone
page such as `join.html` includes them directly:

```html
<link rel="stylesheet" href="/katex/katex.min.css">
<link rel="stylesheet" href="/highlight/highlight.min.css">
```

The bundled theme is highlight.js’s `1c-light`. Replacing the stylesheet
changes all pages. `PUBLIC_HIGHLIGHT_CSS_PATH` changes the URL reported to the
component only.

## Security Model

Encryption is optional. The presenter’s browser decrypts encrypted quizzes
locally and sends the plain quiz to the server. Anyone with the plain file
and presenter name can derive the [presenter token](docs/decisions/PRESENTER-TOKEN.md).
Students join with a room code. See [Security Architecture](docs/development/SECURITY_ARCHITECTURE.md)
for access controls and storage.

## Server API

### HTTP API

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/config` | Endpoint discovery and protocol version. See [Service discovery](#service-discovery). |
| `POST` | `/api/practice/refresh` | Asks the [helper](docs/operations/DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional), if there is one, to look for new practice quizzes. The helper answers `202` and ignores the body. With the supplied Caddyfile and no helper, the response is `502`. |
| `GET` | `/api/practice` | The practice catalog: `{ quizzes: [{ id, category, title, description, lecturer, lecture, unit, keywords, language, questionCount }], version? }`, in catalog order. No answers. `lecturer`, `lecture` and `keywords` are lists, possibly empty; other missing values are `null`. `version` is the git commit the catalog was copied from, if a `.commit` file next to it says so. |

There is deliberately no endpoint that lists rooms or sessions: the application
has no administrator role, and a room can only be reached by knowing its id.

### Service discovery

The component asks the server where its own endpoints are, once per origin:

```
GET /api/config
```

```json
{
  "protocolVersion": 1,
  "serverVersion": "1.0.0",
  "maxQuizSize": 1048576,
  "ws": "/ws",
  "join": "/join.html",
  "control": "/control.html",
  "katexCss": "/katex/katex.min.css",
  "highlightCss": "/highlight/highlight.min.css"
}
```

The component requests `/api/config` at the server origin. It requires a
compatible `protocolVersion` and five nonempty strings, `ws`, `join`, `control`,
`katexCss` and `highlightCss`. It resolves these against the server base URL.
`serverVersion` identifies the release. `maxQuizSize` lets the component check
the size of the whole `create_room` message before sending it.
See [backend configuration](docs/operations/DEPLOY.md#13-backend-configuration) for path overrides.

### Protocol versioning

[PROTOCOL_VERSION](packages/ld-quiz/src/protocol.js) tracks wire compatibility
independently of package releases. Optional fields that older peers can ignore
don't change it. If a handshake omits the version or sends an incompatible one,
the server replies with an error code of `protocol_mismatch` and closes the
socket. This doesn't count against the failure limit.

### WebSocket Messages

All messages are JSON objects with a `type` field.

Messages that open a conversation (`create_room`, `join_room`, `rejoin_room`,
`control_connect`, `room_status`, `start_practice`) also carry `protocolVersion`; see
[Protocol versioning](#protocol-versioning).

**Presenter → Server:**
- `create_room`: Open a room or resume an unfinished one
  - `presenterToken`: [SHA-256 of the normalized presenter name, a NUL and the serialized quiz](docs/decisions/PRESENTER-TOKEN.md#1-what-the-token-is-and-why-it-matters)
  - `presenterName`: Optional session label for the export
  - `quiz`: The decrypted quiz object
- `control_connect`: Attach the control window with both `roomId` and `presenterToken`
- `get_participants`: Request the participant list
- `kick_participant`: Remove the participant identified by `participantId`
- `export_results`: Request the current statistics
- `end_game`: End the quiz immediately
- `start_game`: Begin the quiz
- `end_question`: Close the current question and show results after the grace period
- `next_question`: From a question's results, advance to the next question or end the game. Ignored
  at any other time, so that sending it twice cannot skip a question
- `accept_answer`: While a short-answer question's results are shown, count an answer as correct after
  all. Every answer in the same normalized form is re-scored, and `results` and `question_results` are
  sent again. Ignored, without an error, once the quiz has moved on
  - `questionIndex`: The question whose results are shown
  - `answer`: Any spelling of the answer, as listed in `question_results`
  - `accepted`: Optional, default `true`; `false` takes an earlier acceptance back. Answers the server
    matched itself cannot be counted as wrong this way

**Participant → Server:**
- `room_status`: Check a live room by `roomId` before joining
- `join_room`: Join a room with a name
  - `roomId`: Room to join
  - `name`: Participant display name
  - `consent`: Optional; only `true` counts, and only if the quiz sets `"recordResults": "named"`.
    Agrees to name and final score appearing in the results export
  - Refused with the error code `name_taken` when the quiz sets `"recordResults": "all"` and the
    name is in use
- `set_consent`: Give or withdraw that consent; allowed until the quiz ends
  - `consent`: `true` or `false`
- `rejoin_room`: Come back as an existing participant after a dropped connection or a reload
  - `roomId`: Room to rejoin
  - `resumeToken`: The token received in `joined`
- `submit_answer`: Submit an answer or replace it. The server accepts valid submissions
  until the grace period expires. Later submissions for that round get `no_open_question`.
  - `questionIndex`: The index from `question`. The server ignores a mismatched index so a delayed
    answer cannot carry over to another question. Older clients may omit it.
  - `answer`: Array of indices into the options as received (multiple-choice), a number (estimation), a string
    (short-answer; no longer than the question's `maxLength`, spacing collapsed and umlauts written out),
    or for ordering every index of the question's `options` as received, once each, in the
    participant's order
- `start_practice`: Start a [practice game](#practice-mode) on this connection
  - `protocolVersion`: The wire-format version the client speaks
  - `quizId`: A catalog `id`
- `practice_next`: In a practice game, skip the rest of the results countdown

**Server → Presenter (component and control window):**
- `room_created`: Reply to `create_room`. Includes `roomId`, `quizTitle`, `totalQuestions`,
  `resumed`, `state`, `currentQuestionIndex`, `participantCount` and `warnings`
- `participant_joined` / `participant_left`: Lobby participant count updates. `count` is
  the number connected right now; `reconnecting` is the number whose connection dropped
  and who may still come back. `participant_left` carries `detached: true` for a dropped
  connection, `participant_joined` carries `rejoined: true` for a return.

- `control_connected`: Initial state after connecting; includes `roomId`, `state`, `quizTitle`, `totalQuestions`, `currentQuestionIndex`, `question`, `closing` (whether the question is in its grace period), `participantCount`, `reconnectingCount`, `leaderboard`, and `options` — the quiz's `recordResults`, `leaderboard` and `showCorrectAnswers` as the room applies them
- `game_started`: Quiz started; includes `questionIndex` and `question`
- `question_started`: Next question is active; includes `questionIndex` and `question`
- `question_closing`: Clients stop submitting for `questionIndex`. The server still accepts
  valid answers and revisions until the grace period expires, then sends `question_results`.
  Omitted when the delay is zero
- `question_results`: Question ended; includes `questionIndex`, `answers`, and `leaderboard`. Sent
  again after `accept_answer`; an answer the presenter accepted carries `acceptedByPresenter: true`
- `answer_count`: Live count of submitted answers during a question. A changed answer does not
  change the count, and sends none
- `participants_list`: Reply to `get_participants`; each entry has `id`, `name`, `score` and `connected`.
  A quiz with `"recordResults": "all"` also lists those who are gone for good but left answers
  (`left: true`) and those the presenter removed (`removed: true`)
- `game_ended` / `results_export`: The quiz ended, or reply to `export_results`; `statistics` holds the
  per-question summary, `recordResults` (`none`, `named` or `all`), `recordsNamedResults`, and
  `namedResults` — `{ name, score }` of the participants who consented, or `null` before the quiz has
  ended or when the quiz does not ask. With `"recordResults": "all"`, once the quiz has ended,
  `individualResults` lists every participant as `{ name, score, answers, removed? }`, each answer as
  `{ questionIndex, answer, points, acceptedByPresenter? }`; `null` otherwise

**Server → Participant (`quiz-client.js`):**
- `kicked`: The presenter removed this participant. The socket closes.
- `room_status`: Reply to `room_status`; includes `state`, `quizTitle`, `totalQuestions`,
  `currentQuestionIndex`, `participantCount`, `recordsNamedResults` (whether to offer consent) and
  `recordResults` (`all`: say that name and answers are recorded)
- `joined`: Successfully joined; includes `participantId`, `quizTitle` and `resumeToken` (a secret
  sent only to this participant, kept in the tab's `sessionStorage`, and used by `rejoin_room`), and
  `recordsNamedResults`, `recordResults` and `consent` as the server recorded them
- `rejoined`: Reply to a successful `rejoin_room`; includes `participantId`, `quizTitle`, `state`,
  `answeredQuestions`, `recordsNamedResults`, `recordResults` and `consent`, followed by the current `question`,
  `question_closing` during its grace period, `results` or `game_ended`
- `consent_updated`: Reply to an accepted `set_consent`; includes `consent`
- `rejoin_failed`: The token is unknown or expired, or the room is gone. Join again as a new participant
- `question`: New question available; includes `questionIndex`, `totalQuestions`, `question`,
  `timeRemainingMs` (the time left as the server sees it, `null` without a time limit), `startTime`
  (when the question started, by the server's clock; only for pages from before `timeRemainingMs`,
  since a phone's clock may be wrong), and `alreadyAnswered` when it is replayed to somebody who has already answered, with `yourAnswer`,
  their answer as they gave it (for ordering, in the shown order), so the page can show it again and
  offer to change it. `question` carries
  `type`, `text`, `options` and `timeLimit`, and for a short-answer question `answerLength: { min, max }`
  and `maxLength`, derived from the accepted answers — never the answers themselves. A
  multiple-choice question's `options` come as written, or with `randomOrder: true` in an order of
  this participant's own, the same again for a rejoin. An ordering
  question's `options` are shuffled, the same for everybody in the room and never in the correct
  order
- `question_closing`: Stop submitting for this `questionIndex`. Sent when the grace period
  starts and to anyone joining or reconnecting during it. Omitted when the delay is zero.
- `answer_accepted`: The server accepted the answer. A revision carries `replaced: true`.
  If an answer triggers immediate scoring, `results` follows instead.
- `results`: Round results with `leaderboard`, `questionIndex`, and `waiting`. In a practice game
  also `practice: true`, `totalQuestions` and `advanceInMs` (time left on the countdown). An estimate
  scored in bands (a question with `bands`, or any in a practice game) has `feedback` with `band` (the
  `within` of the band it fell in, or `null`), `points`, `bestBand` (`true` for the first band) and
  `widestBand` (the last band's `within`) instead of a rank. Sent again when the
  presenter accepts a short answer after all; the `feedback` of those who gave it then carries
  `acceptedByPresenter: true`. For an ordering question, `feedback.question.options` are the items
  as they were shown and `feedback.answer` the participant's order as indices into them. For a
  multiple-choice question, too, `feedback.question.options` are in the order this participant saw
  them, and `feedback.answer` and `feedback.expected.correctIndices` are indices into them.
  - In a quiz whose `leaderboard` is `rank-only` or `none` there is **no** `leaderboard` field.
    Instead: `leaderboardMode`, and `standing` with the participant's own `score` and, for
    `rank-only`, `rank` and `of` (how many take part). Nothing about anybody else is sent
  - In a quiz that sets `showCorrectAnswers`, `feedback.expected` holds the correct answer:
    `correctIndices`, `correctAnswer`, `acceptedAnswers` (written out) or, for an ordering question,
    `order` — indices into `feedback.question.options`, in the correct order
- `game_ended`: Final results; includes `leaderboard` — or `leaderboardMode` and `standing`, as for
  `results` — and in a practice game `summary: { score, maxScore, correct, total }`

A practice game answers `start_practice` with `joined` (plus `practice: true` and
`practiceQuizId`) and then the first `question`; `rejoined` carries the same two fields.
An unknown quiz id is refused with an `error` whose `code` is `practice_unavailable`.

**In a student-driven exam** the messages above apply to joining, rejoining, removing and
exporting; `submit_answer`, `end_question` and `next_question` do nothing. `room_created`,
`control_connected`, `room_status`, `joined` and `rejoined` carry `exam: { minutes, showCorrectAnswers }`,
and the state of a running exam is `exam`. In addition:

- Participant → Server. `position` counts a student's own questions from 0; a message for any other
  than the current one is ignored or refused, never applied
  - `exam_answer`: `position`, `answer` (`null` for none) and `revision`, a number the page counts up. Saves the answer
  - `exam_next`: `position` and `answer`. Saves it and goes on for good
  - `exam_end`: `position` and `answer`. Saves it and ends this student's exam
  - `exam_leave`: Leaves for good, without results
- Presenter → Server
  - `start_game` starts the exam (refused with `exam_no_participants` in an empty room), `end_game` ends it for everybody
  - `exam_extra_time`: `participantId` or `null` for everybody, and `minutes`: the extra time **in total**, not what to add
  - `admit_participant`: `requestId`, and `seat` as the request showed it. Nothing happens if it has changed since
  - `refuse_participant`: `requestId`
  - `accept_answer`: as in a live quiz, for any `questionIndex`, after the exam
  - `export_results`: refused with `exam_running` before the end
- Server → Participant
  - `exam_question`: `position`, `totalQuestions`, `question` (as in `question`), `yourAnswer` and `timeRemainingMs`
  - `exam_saved`: `position` and `revision`
  - `exam_time`: `minutes` and `timeRemainingMs` (`null` before the start), when the lecturer has changed the time
  - `exam_waiting`: This student's exam has ended, others have not; `endedBy` is `student`, `time` or `lecturer`
  - `exam_left`: Reply to `exam_leave`
  - `admission_pending` / `admission_refused`: Replies to `join_room` after the start; `joined` follows if the lecturer agrees
  - `game_ended`: `exam: true`, `score`, `maxScore` and, with `showCorrectAnswers`, `review`: one entry per question in this
    student's order. Sent again with `revised: true` after `accept_answer`. No `score` if the exam never started
- Server → Presenter
  - `exam_started`: `timeRemainingMs`, `closesInMs` (when the room expires) and `participantCount`
  - `exam_progress`: `state`, `minutes`, `extraMinutes`, `totalQuestions`, `timeRemainingMs`, `participants`
    (`id`, `name`, `connected`, `status`: `waiting`, `working`, `ended`, `left` or `removed`, `extraMinutes`, `position`,
    `timeRemainingMs`) and `admissions` (`id`, `name`, `seat`: `new`, `away`, `connected` or `ended`). No answers and no scores

**Server → Any Client:**
- `error`: Error message from the server

A participant socket that another connection takes over with the same resume token is
closed with code `4000`; the join page does not reconnect after it.

## Browser Support

This application targets modern browsers (released within the last year). It uses:
- Web Components (Custom Elements, Shadow DOM)
- ES Modules
- Web Crypto API
- Native WebSocket
- CSS Custom Properties

## License

BSD-3-Clause (same as the underlying crypto library and LectureDoc2)
