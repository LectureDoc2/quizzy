# Architecture

## Terminology

| Term | What it means |
|---|---|
| **Quizzy server** | The deployment described by `DEPLOY.md`: **Caddy** in front, the **API server** (Node, Express + `ws`) behind it. Together they serve the application pages and answer `/api/config` and `/ws`. A server may also run the practice helper and a render service; see [the programs on the server](#the-programs-on-the-server). |
| **practice helper** | An optional program that keeps the practice quizzes up to date with a git repository. |
| **render worker** | A process that turns the math and code of one quiz into HTML, and then exits. |
| **deck** | The presentation carrying `<ld-quiz>` — a page on the Quizzy server or a slide set published elsewhere. |
| **`server-url`** | The attribute on `<ld-quiz>` naming the Quizzy server the deck talks to. Defaults to the origin the deck itself was served from. |
| **participant** / **presenter** | The two human roles. The presenter has the deck plus a control window; participants have their phones. |
| **student-driven exam** | A room in which every participant works through the questions alone, in an order of their own, within one time limit (`"mode": "exam"`). |
| **practice** | A game one participant plays alone, with no presenter, from a quiz in the server's **practice catalog**. The API server moves it on by itself. |

The component resolves the API, pages and stylesheets against `server-url`,
regardless of where the script loads from. See the [embedding guide](../../packages/ld-quiz/README.md).

Caddy serves static files and proxies the [HTTP API and WebSocket](../../README.md#server-api)
to Node.

The build generates the [installed designs](../operations/THEMING.md) from the same pages.
Caddy selects the HTML and local `/theme/` assets using `QUIZZY_THEME`.
The original pages live in `dist/app` and the example in `dist/themes/dhbw`.
Both use the same scripts, component and API. No theme setting travels over
the quiz protocol or requires a configuration request from the browser.

---

## The simple case: one server, nothing else

This is the whole system for most users: without its optional sections, it is what
`DEPLOY.md` produces.

```mermaid
flowchart TB
    subgraph qs["Quizzy server — serves the deck too"]
        direction TB
        caddy["<b>Caddy</b><br/>index · demo · join · control<br/>styles · katex<br/>/component/ld-quiz.js"]
        api["<b>API server</b> (Node)<br/>GET /api/config · /api/practice<br/>WSS /ws"]
        caddy -->|"reverse proxy<br/>/api/* · /ws"| api
    end

    presenter["Presenter<br/>quiz selected on the home page"]
    control["Control window"]
    phone["Participants"]

    presenter <--> caddy
    control <--> caddy
    phone <--> caddy
    presenter -.->|"window.open"| control
    presenter -.->|"QR code"| phone
```

Choose a JSON quiz on the home page. The component and API share an origin,
so you can omit `server-url`.

## The programs on the server

| Program | Runs | What it does | Talks to |
|---|---|---|---|
| **Caddy** | always | TLS, static files, reverse proxy | the API server; the practice helper, if there is one |
| **API server**, "the backend" (`apps/server/src/server.js`) | always | Every room, exam and practice game, all in its memory | Caddy, the render workers |
| **Render worker** (`apps/server/src/render-worker.js`) | briefly, one per quiz | Renders the formulas and the code of one quiz | the API server or practice helper that requested the render |
| **Practice helper** (`packages/cli/src/practice-sync.js`) | optional | Downloads practice quizzes from a git repository, checks them and switches to the new version | the repository, the render workers, Caddy |

```mermaid
flowchart LR
    repo["Practice repository"]
    subgraph host["Quizzy server"]
        caddy5["<b>Caddy</b>"]
        api5["<b>API server</b>"]
        helper5["<b>Practice helper</b><br/>optional"]
        files5[("practice quizzes<br/>on disk")]
        worker5["<b>Render worker</b><br/>one per quiz"]
    end
    caddy5 -->|"/api/* · /ws"| api5
    caddy5 -->|"/api/practice/refresh"| helper5
    helper5 -->|"git, https"| repo
    helper5 -->|"writes"| files5
    api5 -->|"reads"| files5
    api5 --> worker5
    helper5 --> worker5
```

The helper is not part of the backend, and the two never talk to each other: the
helper writes files, the backend notices that they changed. The helper needs the network
and a directory to write to, and the process that holds every running lecture should have
as little of both as possible. Without the helper, the backend reads a catalog that
somebody put on the server, or practice mode is off.

By default the backend and the helper start the render workers themselves, as child processes.
[DEPLOY.md §11c](../operations/DEPLOY.md#11c-render-worker-service-recommended) has systemd
start them instead, better isolated. [SECURITY_ARCHITECTURE.md §6](SECURITY_ARCHITECTURE.md#6-render-sandbox)
explains why rendering has a process of its own.

## The second case: the deck lives somewhere else

A LectureDoc2 slide set is published to its own site. The deck bundles the
component from npm, or loads it from the Quizzy server — either way the
Quizzy server is now a *different origin* from the deck.

```mermaid
flowchart LR
    subgraph site["Deck site — e.g. delors.github.io"]
        deck["Deck HTML<br/>ld-quiz element with server-url<br/>component bundled in by LectureDoc2,<br/>or loaded from /component/"]
    end

    subgraph qs2["Quizzy server"]
        caddy2["Caddy"]
        api2["API server"]
        caddy2 -->|"/api/* · /ws"| api2
    end

    phone2["Participants<br/>join page"]
    deck -->|"GET /api/config<br/>WSS /ws"| caddy2
    phone2 <--> caddy2
```

Only two things change: the deck sets `server-url`, and the Quizzy server must
allow that origin. For static files it already does: Caddy sends
`Access-Control-Allow-Origin: *` with every one, so the component and its
stylesheets load from anywhere. The API's CORS is the API server's, governed by
`ALLOWED_ORIGINS` (DEPLOY.md §13). Everything else — the join page, the control
window, the protocol — is identical.

---

## Which files belong to which part

The browser code has to be bundled before anything can serve it: it imports the
crypto library by its bare specifier (`@lecturedoc2/libcrypto`), which browsers
cannot resolve on their own. `build.js` uses esbuild to bundle each browser entry
point, inlining the library, and assembles the static files in `dist/`.

The component and the site can be deployed separately.

```mermaid
flowchart TB
    subgraph src["Sources"]
        comp["<b>packages/ld-quiz/</b><br/>ld-quiz.js · protocol.js<br/>quiz-styles.js · qr-canvas.js"]
        web["<b>apps/web/src/</b><br/>index · demo · join · control<br/>styles · js/ · locales/"]
        vendor["<b>apps/web/vendor/</b><br/>katex/ · highlight/"]
        themes["<b>apps/web/themes/</b><br/>dhbw/ · installed.json"]
        core["<b>packages/quiz-core/</b><br/>quiz-validator.js · short-answer.js<br/>quiz-encryption.js · …"]
        srv["<b>apps/server/src/</b><br/>server.js · rooms.js<br/>exam.js · questions.js<br/>render-sandbox.js"]
        cli["<b>packages/cli/src/</b><br/>practice-sync.js<br/>validate-quiz.js · encrypt-quiz.js · …"]
    end

    subgraph out["dist/"]
        cdir["<b>component/</b><br/>{version}/ld-quiz.js<br/>ld-quiz.js · version.json"]
        adir["<b>app/</b><br/>*.html · styles/ · katex/<br/>js/quiz-client.js · js/quiz-control.js"]
    end

    npmpkg(["npm · @lecturedoc2/quizzy<br/><i>src/ only</i>"])

    comp -->|"esbuild"| cdir
    web -->|"esbuild + copy"| adir
    vendor -->|"copy"| adir
    themes --> tdir["themes/{name}/ · HTML + assets"]
    web --> tdir
    core -->|"bundled into js/"| adir
    core --> node3
    tdir --> caddy4
    comp ==>|"npm publish"| npmpkg
    cdir --> caddy3["Caddy · /component/*"]
    adir --> caddy4["Caddy · /*"]
    srv --> node3["API server"]
    core --> helper3["Practice helper (optional)<br/>and command-line tools"]
    srv --> helper3
    cli --> helper3

    classDef pkg fill:transparent,stroke-dasharray:4 3
    class npmpkg pkg
```

A deck can load the bundle from `dist/component/` or bundle the npm package
itself. In both cases the Quizzy server still supplies the pages and styles
in `dist/app/` and the selected theme directory.

| URL | Source | Served from | Cache |
|---|---|---|---|
| `/component/<version>/ld-quiz.js` | `packages/ld-quiz/src/ld-quiz.js`, bundled | `dist/component/` | immutable, one year — pin this |
| `/component/ld-quiz.js` | the same bundle | `dist/component/` | `no-cache`; tracks the deployment |
| `/`, `/join.html`, `/practice.html`, `/control.html`, `/demo.html`, `/documentation.html`, `/tools.html` (a redirect) | `apps/web/src/*.html` | `dist/app/` or `dist/themes/<name>/` | no-store |
| `/theme/*` | selected CSS and images | `dist/themes/<name>/theme/` | no-cache |
| `/quizzy-system-prompt.md` | `apps/web/src/`, copied | `dist/app/` | default |
| `/demo-quizzes/*` | `apps/web/demo-quizzes/`, copied | `dist/app/` | default |
| `/js/*` | `apps/web/src/js/`, bundled | `dist/app/` | default |
| `/styles/*` | `apps/web/src/styles/`, copied | `dist/app/` | default |
| `/katex/*`, `/highlight/*` | `apps/web/vendor/`, copied | `dist/app/` | default |
| `/styles/quiz-tokens.css` | the design tokens (`--quiz-*`) in `packages/ld-quiz/src/quiz-styles.js`, written by `apps/web/build.js` | `dist/app/` | default |
| `/api/config`, `/api/practice`, `/ws` | `apps/server/src/` | API server, via Caddy | — |
| `/api/practice/refresh` | `packages/cli/src/practice-sync.js` | the optional practice helper, via Caddy | — |

The component links the KaTeX stylesheet from the Quizzy server. Its relative
font URLs then resolve against that stylesheet even on a cross-origin deck.

---

## Language

The participant pages (`join.html`, `practice.html`) speak German or English, as
the student's browser prefers (`navigator.languages`), and English when it
prefers neither; `?lang=de` or `?lang=en` overrides that and is carried along on
the pages' own links. Nothing is stored on the device to remember the choice.

The texts live in one resource file per language, `apps/web/src/locales/`,
which esbuild inlines into the page bundles; `apps/web/src/js/i18n.js` picks the language
and fills them in. The lecturer's pages, the `<ld-quiz>` component and the
authoring tools are still English only.

The API server does not know the student's language and does not need to. Every
error a participant can receive carries a machine-readable `code` (and `params`
where the text has numbers in it, e.g. `{ "code": "name_too_short", "params":
{ "min": 2 } }`); the join page shows the translation of `error.<code>`. The
English `message` stays in every error, for the clients that do not translate
yet. Both fields are additive, so the protocol version did not change.

---

## Authoring runs in the browser, not on the server

The tools section of `/documentation.html` (the documentation for quiz
authors; `/tools.html` redirects there) validates a quiz, encrypts one,
generates a `secret`, and turns source code and formulas into a quiz string and
back. All five run in the author's tab, and the password stays there. The API server
has no route for any of them.

The page and the command-line tools in `packages/cli/` share `@quizzy/core`
(`packages/quiz-core/`): the validator, which the server also runs before it creates a
room, the authoring advice and the encryption
([SECURITY_ARCHITECTURE.md §4](SECURITY_ARCHITECTURE.md#4-quiz-confidentiality)).

- **Secure context.** `crypto.subtle` is undefined outside HTTPS and
  `localhost`, so encryption is unavailable on a plain-HTTP deployment. The page
  detects this and says so; validation is pure JavaScript and keeps working.
- **Nothing is uploaded.** The page's CSP carries `connect-src 'none'`, so the browser
  enforces it.

---

## Service discovery

The component is told one thing, `server-url`, and asks for the rest.

```mermaid
sequenceDiagram
    participant D as Deck
    participant C as Caddy
    participant A as API server

    Note over D: the ld-quiz element
    D->>C: GET /api/config
    C->>A: proxy
    A-->>D: { protocolVersion, ws, join,<br/>control, katexCss, highlightCss,<br/>serverVersion, maxQuizSize }
    Note over D: refuses to continue on a<br/>protocolVersion mismatch —<br/>no fallback to hardcoded paths
    D->>C: link katexCss and highlightCss into the shadow root
    D->>C: WSS upgrade on ws
```

One fetch per origin, shared by every `<ld-quiz>` on the page — a deck can carry
a dozen. The response and the version gate are specified in the README, under
"Service discovery" and "Protocol versioning". `PROTOCOL_VERSION` lives in
`packages/ld-quiz/src/protocol.js`, which the API server and the pages import as
`@lecturedoc2/quizzy/protocol` from the workspace, so the two halves cannot
disagree about it within one checkout.

---

## Playing a round

```mermaid
sequenceDiagram
    autonumber
    participant D as Deck
    participant K as Control window
    participant A as API server
    participant P as Participant

    D->>A: create_room (protocolVersion, presenterToken, presenterName, quiz)
    Note over A: the quiz is validated for shape<br/>before a room exists at all —<br/>see quiz-validator.js
    A-->>D: room_created { roomId }
    Note over D: renders the join URL and its QR code
    D->>K: window.open(control.html)
    K->>A: control_connect (protocolVersion, roomId, presenterToken)
    A-->>K: control_connected

    P->>A: join_room { protocolVersion, roomId, name, consent? }
    A-->>P: joined
    A-->>D: participant_joined
    A-->>K: participant_joined

    K->>A: start_game
    A-->>P: question
    A-->>K: game_started

    P->>A: submit_answer
    Note over A: rejected, not coerced,<br/>if it is not the shape<br/>this question accepts
    Note over P: Other participants are still answering
    A-->>P: answer_accepted
    A-->>K: answer_count

    opt changed while others are still answering
    P->>A: submit_answer
    Note over A: replaces the earlier answer,<br/>the count stays as it is
    A-->>P: answer_accepted { replaced }
    end

    Note over A: closes on the time limit, once every<br/>present participant has answered, or when<br/>the presenter selects End Question (end_question)
    opt live answer grace period (default 750 ms)
    A-->>P: question_closing { questionIndex }
    A-->>K: question_closing
    Note over P: Disable Submit and Resubmit
    Note over K: Disable End Question
    Note over A: Accept first answers and revisions until<br/>the fixed cutoff, then score once
    end
    A-->>D: question_results
    A-->>K: question_results
    A-->>P: results

    opt a right short answer the matching missed
        K->>A: accept_answer { questionIndex, answer }
        Note over A: re-scores every answer<br/>in the same normalized form
        A-->>P: results
        A-->>K: question_results
    end

    K->>A: next_question
    Note over A: No more questions
    A-->>D: game_ended
    A-->>K: game_ended (statistics)
    A-->>P: game_ended
```

Participants can resume, like the presenter. A dropped participant socket
*detaches* the participant rather than deleting them: they keep their score and
their place on the leaderboard, and stay out of everything that is about who is
present, such as the count that auto-ends a question. The join page reconnects with
backoff and jitter and presents the resume token it received in `joined`
(`rejoin_room`). The token lives in memory and, for a reload, in the tab's
`sessionStorage`. Detached participants are forgotten after
`DETACHED_RETENTION_MINUTES`. See `PARTICIPANT-REATTACH.md`.

`question` says how much time is left (`timeRemainingMs`), because a phone's clock
may be wrong. The page counts down from there by `steady-clock.js`, which neither
jumps when the phone corrects its clock nor stands still while the phone sleeps. The
message also keeps `startTime`, for pages loaded before `timeRemainingMs` existed.

## An exam: one lane per student

A live quiz has one open question for the whole room. In a student-driven exam every
student has a *lane*: their own order, position, answers and deadline
(`apps/server/src/exam.js`). The room is in the state `exam` from start to
end. The lecturer watches, lets latecomers in, and can give extra time or end the exam.
They can also approve a change of device, which continues the same attempt, or remove a
student, which ends the attempt and keeps its answers, marked as removed
([EXAM-MODE.md §4](../decisions/EXAM-MODE.md#4-joining-coming-back-leaving)).

```mermaid
sequenceDiagram
    autonumber
    participant K as Control window
    participant A as API server
    participant P as Student
    participant L as Latecomer

    P->>A: join_room
    A-->>P: joined { exam }
    K->>A: start_game
    A-->>K: exam_started
    A-->>P: exam_question { position 0, timeRemainingMs }
    Note over A,K: exam_progress, at most twice a second:<br/>who is where, no answers, no scores

    P->>A: exam_answer (half a second after the last change)
    A-->>P: exam_saved
    P->>A: exam_next { answer }
    A-->>P: exam_question { position 1 }

    L->>A: join_room
    A-->>L: admission_pending
    A-->>K: exam_progress { admissions }
    K->>A: admit_participant
    A-->>L: joined, exam_question

    P->>A: exam_end { answer }
    A-->>P: exam_waiting
    Note over A: the last lane ends: by its student,<br/>the time, or the lecturer
    Note over A: only now are answers scored
    A-->>P: game_ended { score, review? }
    A-->>L: game_ended { score, review? }
    A-->>K: game_ended (statistics)
```

On the page, `exam-page.js` draws the student's screens and `exam-control.js` the
lecturer's panel. `quiz-client.js` and `quiz-control.js` keep the connection.
`answer-fields.js` holds the fields for answering a question, `confirm-dialog.js`
the question before something final, and `steady-clock.js` the clock the student's
countdown runs by; live quizzes use all three as well. The
reasons for the design are in [EXAM-MODE.md](../decisions/EXAM-MODE.md).

## Practice: a round with nobody presenting

A practice game is an ordinary room with its presenter taken out. Everything
that makes a room close a question by itself already existed — the time limit,
and "every connected participant has answered", which with one participant
means *as soon as they answer*. What practice adds is the one step a presenter
used to take: after `practiceResultsMs` (the catalog's `resultsSeconds`) on a
results screen, the API server sends the next question, or ends the game.

```mermaid
sequenceDiagram
    autonumber
    participant S as Student (join page)
    participant A as API server

    Note over A: practice catalog loaded at start,<br/>on SIGHUP and when it changed, each quiz through<br/>the same pipeline as create_room
    S->>A: GET /api/practice (from practice.html)
    S->>A: start_practice { protocolVersion, quizId }
    A-->>S: joined { practice, resumeToken }
    A-->>S: question
    S->>A: submit_answer
    A-->>S: results { feedback, advanceInMs }
    Note over A: waits advanceInMs — only<br/>while the student is connected
    S->>A: practice_next (optional: skip the wait)
    A-->>S: question … game_ended { summary }
```

The catalog may be kept up to date by a separate process that follows a git repository
(`packages/cli/src/practice-sync.js`, [DEPLOY.md §11d](../operations/DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional)).
The helper checks each release before switching the `current` link, also one it
still has from before. If there is nothing newer when it starts, it checks the one
in use, which stays in place either way.
The API server checks the main catalog path every `PRACTICE_CATALOG_WATCH_SECONDS`.
On a change it loads and renders the candidate independently. A missing, empty
or invalid candidate leaves the active catalog in place. Helper and API server try
a version again only if every error may pass by itself, such as a renderer that did
not answer. The two services can share the render socket and the optional
`PRACTICE_UPDATE_LOG`.

The design points that are not obvious from the diagram:

- **One quiz, many games.** The backend validates, renders and freezes each quiz once per load; every game of it shares that object. A practice room is therefore
  small, which is what lets a hall practise at once.
- **Invisible to everyone else.** `join_room`, `room_status` and
  `control_connect` answer a practice room's id exactly as they answer an
  unknown one. Its presenter token is random and never handed out.
- **Its own quotas.** Practice games are counted apart from lecture rooms
  (`MAX_PRACTICE_ROOMS`, `maxPracticeGamesPerIp`), so practising can never stop
  a lecture from opening a room.
- **It waits for an absent student.** The countdown is only armed while the
  student is connected; a dropped connection leaves the game on its next results
  screen, and `rejoin_room` starts the countdown again. A finished game is
  removed as soon as its socket closes, an abandoned one after
  `DETACHED_RETENTION_MINUTES`.
- **Feedback.** Practice respects `showCorrectAnswers` and scores estimates by
  relative error. See [Quiz JSON Format](../../README.md#quiz-json-format).

---

A restart ends every game. Optional [practice totals](../../README.md#usage-statistics)
and the update log survive on disk. Neither can restore an individual game.

See the [documentation index](../../README.md#documentation) for operations and security guides.
