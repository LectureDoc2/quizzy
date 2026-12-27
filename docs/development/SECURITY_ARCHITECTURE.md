# Security Architecture

What Quizzy protects, against whom, and how. This document is the overview: it
says which mechanism answers which threat and why it is shaped the way it is,
and links to the documents that hold the details. Terms such as *Quizzy server*,
*API server*, *practice helper*, *deck* and *`server-url`* are used as defined in
[ARCHITECTURE.md](ARCHITECTURE.md#terminology).

---

## 1. Assets and roles

| Asset | Why it matters | Mainly protected by |
|---|---|---|
| **Availability of running lectures** | Every room lives in the memory of one API server process. Whatever stops or freezes that process ends every lecture on the host at once | §5, §6, §8 |
| **Control of a room** | The presenter token starts, advances and ends questions, kicks participants and decides what is scored | §3 |
| **Correct answers during an exam** | In a student-driven exam, students who have finished sit next to students who have not | §11a |
| **Quiz content before it is shown** | An encrypted quiz ships inside the deck, so every participant holds the ciphertext; its plaintext also determines the presenter token | §4 |
| **Participant data** | Names, answers and scores, in a setting where results may count towards a grade | §3, §11 |
| **The site itself** | `dist/app` and the component are loaded by every presenter and participant. Whoever can change them runs code in all of those browsers | §9, §10 |
| **Host credentials** | Caddy's TLS private keys; on the DNS-01 profile, a TSIG key with update rights over the DNS zone | §9 |

| Role | Who | Holds |
|---|---|---|
| **Presenter** | The lecturer running a quiz | The quiz file, presenter name and control window |
| **Participant** | A student in the room | The room id, and a resume token for their own seat |
| **Practice student** | Someone playing a catalog quiz alone | A practice game nobody else can see |
| **Anonymous client** | Anyone who can reach the Quizzy server — which includes every student | Nothing. But `create_room` needs no account, so this role can open rooms (§2) |
| **Practice author** | Whoever can change the practice repository, if the server follows one | What students see on the practice page (§9a) |
| **Operator** | Whoever administers the host | root; out of scope as an adversary |

---

## 2. Trust boundaries and threat model

```mermaid
flowchart LR
    subgraph browsers["Browsers"]
        deck["Deck<br/>(its own origin)"]
        pages["join · practice · control · documentation<br/>(Quizzy origin)"]
    end

    subgraph host["Quizzy server host"]
        caddy["Caddy<br/>TLS · static files"]
        api["API server<br/>rooms · scoring"]
        worker["Render worker<br/>KaTeX · highlight.js<br/>one process per quiz"]
        admin["Caddy admin API<br/>/run/caddy/admin.sock"]
        sync["Practice helper (optional)<br/>git, outgoing HTTPS"]
    end
    repo["Practice repository<br/>(GitHub)"]

    deck -->|"WSS /ws · GET /api/config"| caddy
    pages -->|"WSS /ws · GET /api/practice · static files"| caddy
    caddy -->|"loopback only"| api
    api -->|"quiz JSON → strings"| worker
    caddy --- admin
    caddy -->|"look now (socket)"| sync
    repo -->|"quiz files"| sync
    sync -->|"files, read-only"| api
    sync -->|"quiz JSON → strings"| worker
```

| Boundary | What crosses it | Treated as |
|---|---|---|
| Browser → Caddy | HTTP, WebSocket upgrades | Untrusted. TLS ends here |
| Caddy → API server | Proxied `/api/*` and `/ws`, plus `X-Forwarded-For` | The header is believed only from loopback (§8) |
| Client → API server (messages) | Every WebSocket message, **including whole quizzes** | Untrusted, always. See below |
| API server or helper → render worker | One quiz; back come rendered strings | The worker's reply is untrusted (§6) |
| Practice repository → helper → API server | Catalogs and quizzes several people write | Untrusted: checked by the helper, then again like any uploaded quiz (§9a) |
| Anyone → helper, through Caddy | "Look for new quizzes now" | Its content is ignored; acted on at most once a minute (§9a) |
| Quizzy server → browsers | Rendered quiz HTML | Author markup, scrubbed but not escaped (§5, §7) |
| Anything on the host → Caddy admin | A complete new Caddy configuration | Only `caddy` and root may connect (§9) |

**The quiz has two trust levels, and keeping them apart is the core of this
design.** In the browser, quiz markup is treated as the lecturer's own content:
trusted but fallible, so it is scrubbed for accidents (§5) rather than escaped.
On the server, the same content is **attacker-controlled**: `create_room` requires
no account, so anyone who can open a WebSocket can send up to 1 MB of quiz JSON,
and with it formulas and code into the two third-party parsers. Everything the
server does with a quiz is designed for that reading: it validates the shape
before anything else, renders in a separate process (§6), and bounds everything
(§8).

**In scope:** an anonymous network attacker (denial of service, probing for
rooms, malicious quizzes); a malicious participant (crafted answers and names);
a curious participant (reconstructing the quiz or the presenter token from what
the projector shows); a practice author's account in the wrong hands (§9a); a compromised dependency; and limiting the damage of a
compromised API server.

**Out of scope:** a malicious operator; a compromised Caddy or Node binary; the
host of a deck (it serves its own JavaScript to its own visitors); the
presenter's own machine.

---

## 3. Authentication and authorization

Quizzy has no accounts. The [presenter token](../decisions/PRESENTER-TOKEN.md#1-what-the-token-is-and-why-it-matters)
lets a deck resume an unfinished room. The control window must provide both
the room ID and token. The component also sends `presenterName` as a separate
export label. The server cleans it and keeps up to 80 UTF-16 code units.

**The `secret` field helps prevent quiz takeovers.** The component
derives the presenter token from the presenter’s name and the full quiz JSON,
including `secret`. Even if someone guesses the name and knows every other
field, deriving the token is practically impossible while the generated
secret remains private.

Quizzy [generates the secret](../../packages/quiz-core/src/quiz-secret-advice.js)
from 24 random bytes. The browser checker and CLI warn about missing, short or placeholder
secrets.

**Resume tokens** let a participant whose connection dropped return to their
seat: 32 random bytes, handed out once in `joined`, never broadcast or logged,
kept by the server in maps apart from the participant record (which is what
leaderboards are built from), and by the browser in the tab's `sessionStorage`.
They expire `DETACHED_RETENTION_MINUTES` after the socket closed. A second
socket presenting the same token supersedes the first (close code 4000), so two
tabs cannot share a seat. Details: [PARTICIPANT-REATTACH.md](../decisions/PARTICIPANT-REATTACH.md).

**Room ids** are capabilities to *join*, not to control: six characters from a
32-symbol alphabet, about 10⁹ values of which a handful are live. Every probe
gets the same opaque rejection, wrong guesses spend a per-address failure budget
(§8), and there is no endpoint that lists rooms.

**In a running student-driven exam** the room id is no longer enough to join: the
lecturer has to agree, and sees whether the name is new, away, connected or
finished. The resume token of an exam seat stays valid as long as the exam runs.
A seat whose student pressed *Leave* cannot be entered again.

**Practice games** have a random presenter token that is never handed out, and
are invisible to everyone but their student: `join_room`, `room_status` and
`control_connect` answer a practice room's id exactly as they answer an unknown
one.

---

## 4. Quiz confidentiality

**The password protects the contents of an encrypted quiz.** Anyone with
a copy of the deck can try passwords offline. The component decrypts the
quiz in the presenter’s browser.

The browser tools and CLI share [the same encryption settings](../../packages/quiz-core/src/quiz-encryption.js).
They use AES-GCM with a key derived by PBKDF2-HMAC-SHA256. New files use
600,000 iterations. Each file stores its own count.

The API server receives the plaintext quiz at `create_room` and keeps
it in memory for the room's lifetime. The practice publisher rejects a quiz with a `secret`.
The backend strips the field when loading a catalog directly.

---

## 5. Input handling

**On the server**, every message is bounded before it is understood:

- 1 MB per message (`maxPayload` of `ws`, which refuses a larger frame before it
  becomes a message), a per-socket message rate, `JSON.parse` inside `try`, and a protocol-version gate on every
  handshake message.
- **Quiz shape first.** `quiz-validator.js` rejects anything not shaped like a quiz
  — question count, option count and string lengths are bounded — before a room
  or a render exists. These limits are denial-of-service bounds, not opinions on
  teaching. A malformed quiz once crashed the process from inside a timer.
- **Answers are rejected, not coerced**, if they are not the shape the current
  question accepts (`checkAnswer` in `questions.js`). A short answer longer than four
  times the limit for its question is refused before it is normalized.
- **Names** are either a name of 2–120 characters or a matriculation number of
  6–16 digits. A name consists of letters, with spaces, hyphens and apostrophes
  between them; a letter with its accents counts as one character. Both must pass a
  blocklist (`name-rules.js`, `name-validator.js`). Anything longer than 1,200 UTF-16
  code units is refused before it is normalized.
- Every handler sits inside a catch-all that logs and answers "Invalid message".
- **The practice catalog** may be written by several people, so its files count as
  input too. Each must be an ordinary file of at most 1 MB inside the directory of
  the catalog that lists it, by its real path, so a symbolic link cannot lead out.
  Every quiz takes the path of an uploaded one, through validation and the render
  sandbox. At startup or on an explicit reload, the backend skips and logs
  broken entries. A failed automatic update preserves the active catalog.

**The rendering pipeline** (`quiz-pipeline.js`, run only in the render worker,
§6) turns markup into HTML in an order that matters. Code blocks are highlighted
and escaped first. The sanitizer then scrubs the markup *around* them. KaTeX
runs last and skips the code regions. The other orders either eat code samples
that contain `<script>` or read `echo $PATH` as a formula.

**In the browser**, two rules apply:

- **Author markup** goes through `quiz-sanitizer.js`. Live quizzes use a blocklist
  (scripts, style elements, frames, forms, event handlers, executable URLs).
  Practice quizzes additionally restrict tags, attributes and styles (§9a). A blocklist on HTML
  is **not a security boundary**: it exists to stop a lecturer from breaking
  their own quiz with pasted markup.
- **Participant-originated data** (names, free-text answers) is never treated as
  markup. It is escaped or inserted with `textContent`. 

---

## 6. Render sandbox

KaTeX and highlight.js are the two components that parse untrusted input with
third-party code. A bug in either could have serious consequences:

- **Freeze:** a regular expression that backtracks forever, or a macro expansion
  that never ends (both libraries have had such bugs) freezes every lecture.
- **Corruption:** a polluted `Object.prototype` corrupts every room.
- **Takeover:** a compromised release owns the process the moment it is imported.

So the invariant is: **neither package is ever imported into the API server
process.** A test walks `server.js`'s import graph and fails if it reaches
`katex`, `highlight.js` or the pipeline that uses them.

Each quiz is rendered by a fresh `render-worker.js`, which reads the quiz on
stdin and writes the rendered strings to stdout. It is thrown away afterwards,
so whatever happens to one worker cannot affect the next quiz.
`render-sandbox.js` runs it in one of two modes:

| | Child mode (default) | Socket mode (`RENDER_SOCKET`, DEPLOY.md §11c) |
|---|---|---|
| Started by | The API server or the practice helper (§9a), `child_process.spawn` | systemd, one instance per connection |
| File system | Node permission model: read access to the worker's sources, the shared quiz code and the two rendering packages only; no writes | Only the server package, the shared quiz code (`packages/quiz-core`) and `node_modules` exist in its mount namespace; plus the same Node flags |
| Processes, workers, addons | Denied by the permission model | Denied by the permission model; no capabilities |
| Network | Denied by the permission model (Node 26, no `--allow-net`). Should that fail, the backend unit permits loopback only; the helper unit permits outbound traffic, but not to this machine | None (`PrivateNetwork`); the permission model denies it too |
| Prototype pollution | Impossible: `--frozen-intrinsics` | The same |
| `eval`, `new Function` | Disabled | The same |
| Environment | Empty (no `NODE_OPTIONS` to undo the flags) | systemd's minimal one |
| User | The invoking service user (`quizzy` or `quizzy-sync`) | A throwaway `DynamicUser` |
| Limits | Timeout → `SIGKILL`; heap cap; the memory and task caps of the unit that started it | `RuntimeMaxSec`, `MemoryMax`, `CPUQuota`, `TasksMax`, plus the caller's timeout |

Node's documentation is explicit that its permission model is a seat belt that
does not hold against code that is *already malicious*. Child mode therefore
stops accidents and opportunistic exploits; socket mode is the boundary.

**What the API server accepts from a worker:** strings, and nothing else.

1. It validates the quiz itself first; a malformed quiz never reaches a worker.
2. The reply must have exactly as many questions, and per question exactly as many
   options, as the quiz that was sent, all of them strings. The reply may be at
   most `RENDER_MAX_OUTPUT_BYTES`. Warnings and errors are capped in number and
   length.
3. The playable quiz is built from the server's own validated copy, with only
   `text` and `options` taken from the reply. Correct answers, types and time
   limits cannot come from a worker, so a subverted renderer can produce hostile
   *markup* — which is what §7 is for — but cannot change scoring or hand the
   server malformed state. (Swapping two rendered options is still possible,
   and would move a multiple-choice question's correct text, or change an
   ordering question's correct order, which is the order of its `options`; that
   is hostile markup too.)
4. Every failure (timeout, oversized reply, malformed reply, crash, missing
   socket) **fails closed**: the quiz is refused with a sentence the presenter can
   act on. There is no in-process fallback, and no setting that brings the
   renderers back into the API server.

**Capacity:** each sandbox has its own `RENDER_MAX_CONCURRENCY` limit (default 2),
with `RENDER_MAX_QUEUE` waiting (default 16); beyond that the answer is "busy".
A room slot is reserved before the render starts, so a client cannot have more
renders in flight than it may open rooms. Repeated `create_room` with the same
token share one render. A typical quiz takes 75–200 ms, including the process
start.

---

## 7. Browser-side defenses

- **Control, join and practice pages** share one [Caddy policy](../../deploy/caddy/Caddyfile).
  Each page repeats the content restrictions in a meta tag. Scripts and
  connections are limited to the same origin. Images can also use data URLs.
  The pages set a no-referrer policy.
  Inline style attributes support KaTeX and SVG. Caddy adds
  `frame-ancestors 'none'` and `nosniff`. See the [browser tests](../../apps/web/test/browser/csp.test.js).
- **Quiz markup** reaches `innerHTML` on both the join and control pages.
  The sanitizer uses a blocklist, so the policy also blocks inline event
  handlers. The control view inserts participant names and answers as text.
  The practice list displays no quiz markup.
- **`documentation.html`** (the authoring tools): `connect-src 'none'` (§4).
  `tools.html` only redirects there.
- **No ambient authority.** Quizzy sets no cookies. Every privilege travels as an
  explicit token inside a message, so there is nothing for cross-site request
  forgery, or for a cross-site WebSocket connection, to borrow. That is why the
  WebSocket upgrade does not check `Origin`. The planned cookie changes this:
  PRESENTER-TOKEN.md §4 makes an `Origin` check part of that change.
- **CORS:** static files are `Access-Control-Allow-Origin: *`, because decks on
  other origins load the component and stylesheets. The backend's API is GET-only
  and restricted by `ALLOWED_ORIGINS`.
- **Rendering** runs in a worker. Browsers load stylesheets and fonts for
  math and code. The component bundle includes libcrypto and qrcode-generator.
- **Not covered:** on a deck, the component renders inside the deck's origin,
  under whatever policy the deck sets (§12).

---

## 8. Abuse resistance

| Limit | Default | Bounds |
|---|---|---|
| `MAX_MESSAGES_PER_WINDOW` / `MESSAGE_WINDOW_MS` | 60 / 10 s, per socket | A chatty client |
| `MAX_FAILED_ATTEMPTS_PER_WINDOW` | 50 per minute, per address | Room-id guessing |
| `MAX_ROOMS_PER_IP` | 25 | Rooms one address can hold |
| `MAX_SOCKETS_PER_IP` | 500 | Connections one address can hold |
| `MAX_PRACTICE_GAMES_PER_IP` | 300 | Practice games, counted apart from lectures |
| Rooms on the host | 500 lecture, 2000 practice | Memory |
| Seats per exam | 1000 | Seats stay when their connection goes, so `MAX_SOCKETS_PER_IP` does not bound them |
| Requests to be let into an exam | 50 per room | What the lecturer's window has to list |
| Message size | 1 MB | Memory per message |
| `RENDER_*` | §6 | CPU and memory spent rendering |

- **"Per address" means per egress address.** IPv6 clients are bucketed by /64
  (`IPV6_PREFIX_BITS`), because a host can otherwise pick a fresh address per
  connection. The defaults are therefore sized for a NATed lecture hall, not a
  household; DEPLOY.md §13b explains how to size them.
- **Forwarded addresses:** `X-Forwarded-For` is believed only from loopback by
  default (`TRUST_PROXY`), which is right when Caddy shares the host and cannot be
  abused from off-box.
- **Failure budgets survive a reconnect.** Otherwise a prober would get a fresh
  budget with every new socket.
- **Rooms expire:** empty after 90 minutes, finished after
  `ENDED_ROOM_RETENTION_MINUTES` (a student-driven exam after at least 90 minutes), always
  after 12 hours (an exam: counted from its start). A swept room returns its
  slot to its creator's address.
- **The process stays up on an unexpected exception.** One broken room beats
  twenty ended lectures. That is acceptable only because rooms are independent and
  nothing is persisted that could be left half-written.

---

## 9. Deployment hardening

In [production](../operations/DEPLOY.md), Caddy terminates TLS and serves
static files. The API server handles `/ws` and the API routes except
`/api/practice/refresh`, which Caddy sends to the optional helper. The hardening rests on one assumption: **the API server
may one day be compromised**, through a dependency or a bug of our own. The
setup therefore limits what a compromised API server can do:

- **Read-only checkout.** Root owns the checkout, including the pages Caddy
  serves. The [backend unit](../operations/DEPLOY.md#11a-backend-service) gives the service
  a writable state directory for optional practice totals. The optional
  practice update log adds a file shared with the publisher for operational
  events only. Both services can write it, so it is not an audit trail.
- **Loopback traffic.** The default unit combines `IPAddressAllow=localhost`
  and `IPAddressDeny=any`. Other local services may still be reachable.
- **It cannot reconfigure Caddy.** On its default `localhost:2019`, Caddy's admin
  API accepts a whole new configuration from any local process. Through it, a
  compromised backend could serve its own pages, or expose any file and
  environment variable Caddy can read: the TLS keys, the TSIG secret. In
  production the admin API is a Unix socket in `/run/caddy`, a directory only the
  `caddy` user can enter (DEPLOY.md §10c, §11b). Caddy's configuration, state and
  socket directories are also hidden from the backend unit.
- **It runs with almost nothing:** a system user without a shell; no
  capabilities; `NoNewPrivileges`; a read-only system; no devices; protected
  kernel, cgroups and clock; a system-call allowlist (`@system-service` minus
  `@privileged`); memory and task caps. Two things are left out on purpose:
  `MemoryDenyWriteExecute` breaks V8's JIT, and `ProcSubset=pid` hides the
  `/proc/meminfo` from which Node sizes its heap.
- **Secrets stay with Caddy.** `/etc/caddy/quizzy.env` (host name, TSIG
  credentials) is `root:caddy`, mode 0640, and invisible to the backend.
- **Network exposure:** a provider security group and `ufw` (DEPLOY.md §3) expose
  only 80/443 (and SSH); the backend's port can additionally be bound to loopback.

`systemd-analyze security` scores each unit; DEPLOY.md §12 lists the checks that
confirm the layout on a live host.

### 9a. Practice quizzes from a repository

Optionally, the practice quizzes follow a public git repository that several people
write to ([DEPLOY.md §11d](../operations/DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional)).
The design assumes that one of their accounts may be taken over.

- **A process of its own fetches them.** The API server gets neither the network nor a
  writable directory for this; it only reads the result. The helper runs as another
  user and does not hold lecture state. Its unit restricts loopback IP traffic
  but allows local sockets, including the optional render socket.
- **No credentials anywhere.** The repository is public, the helper refuses an address
  with a password in it, and the check of pull requests needs no secret.
- **Nothing is checked out.** git downloads one commit into a bare, temporary repository,
  so links, submodules and hooks in it never take effect. The helper writes the
  `.json` files itself, as ordinary files, after checking names, kinds, number and
  sizes ([practice-files.js](../../packages/quiz-core/src/practice-files.js)). One bad file
  refuses the version; the one in use stays.
- **The check on GitHub is a service to authors, not a protection.** Whoever can change
  the workflow can make it pass. The server repeats every check: the helper checks the
  files, then loads and renders the quizzes as the API server will, which does it once
  more before it uses them (§5, §6).
- **The helper renders in the same sandbox as the API server** (§6). With DEPLOY.md
  §11c, that is the render service: the helper reads `RENDER_SOCKET` like the API
  server, and its user may connect to that socket. In child mode, the helper is what a
  hostile quiz would reach if it broke out of the worker. The price of the shared
  service: a helper that was taken over could keep its connections busy, and new
  lecture quizzes could then not be prepared. Running lectures need no renderer.
- **The refresh address needs no password** because there is nothing to gain. The body
  is discarded, the answer is always the same, and the helper decides by asking the
  repository. By default refresh requests trigger at most one check a minute.
  The running helper remembers its last refusal, and neither fetches nor renders
  that version again unless every error may pass by itself (the renderer failed, or
  the check took too long). Then it tries again after pauses that grow from ten
  minutes to a day. One error that needs a corrected file rules that out.
  Caddy reaches the helper through a socket only Caddy may open.
- **What remains is content.** An author, or whoever has their account, can publish a wrong
  or offensive quiz under the name of the institution. Practice markup
  is an allowlist ([quiz-sanitizer.js](../../apps/server/src/quiz-sanitizer.js)):
  formatting and SVG drawings in colour, but no link targets, no pictures from
  elsewhere, and a limited set of inline styles. `url()` can only name
  something in the page itself (`url(#id)`). Every `<` that does not start an allowed tag
  is escaped, so that removing one tag cannot put another together. Authors are still
  trusted to write the content. The history of the repository says which account did;
  reverting the commit removes it, and `PRACTICE_REPO_REF` freezes a good version. That
  version has to pass the check of the installed Quizzy version, like any other.

---

## 10. Supply chain

The dependency surface is deliberately small. The API server runs on express and
`ws`, its render workers on KaTeX and highlight.js. The practice helper needs no
further package, only `git` on the host. The authoring page and the command line encrypt
quizzes with `@lecturedoc2/libcrypto`. The component decrypts them with the same library, and
draws its QR code with `qrcode-generator`. The build uses esbuild, the tests fast-check and Playwright.

- **The lockfile is the tested tree.** Deployment and CI install with
  `--frozen-lockfile`, and pnpm checks the lockfile against the policies below
  before it installs.
- **No install scripts**, except esbuild's (`allowBuilds` in
  `pnpm-workspace.yaml`): a dependency cannot run code merely by being installed.
- **Nothing younger than three days** (`minimumReleaseAge: 4320`). Hijacked
  releases are usually found and pulled within hours to a few days. An update that
  would need a newer version fails instead of installing it. The delay is no
  longer because vulnerabilities are now exploited about eight days after
  publication on average (BSI, *Die Lage der IT-Sicherheit in Deutschland 2026*),
  and a fix should be installed well before that. A fix that cannot wait three
  days is listed by exact version under `minimumReleaseAgeExclude` in
  `pnpm-workspace.yaml`, and removed once it is three days old.
- **No provenance downgrades** (`trustPolicy: no-downgrade`): a version published
  with weaker evidence of its origin than its predecessors is refused, which is
  what a stolen publish token tends to look like.
- **Updates arrive as pull requests** (Dependabot, daily, with the same three-day
  cooldown), so they pass CI like any other change.
- **CI fails on known advisories** of high or critical severity in production
  dependencies (`pnpm audit --prod --audit-level high`). Exceptions are listed in
  `pnpm-workspace.yaml` under `auditConfig`, each with its reason and expiry.
- **GitHub Actions are pinned to commit SHAs**, which a moved tag cannot change.
  The release job publishes to npm with OIDC trusted publishing and a provenance
  attestation, so there is no long-lived npm token to steal.
- **At runtime**, the render sandbox (§6) also contains supply-chain risk: the two
  packages that parse quiz input are only ever loaded inside a worker.

KaTeX's stylesheet and fonts and highlight.js's stylesheet are **vendored** in
`apps/web/vendor/`, apart from Quizzy's own files in `apps/web/src/`. Updating either package means refreshing those copies too;
`apps/web/test/vendored-assets.test.js` fails until they match the installed packages.

---

## 11. Data protection

The backend holds room state in RAM. A restart discards it.
[Practice statistics](../../README.md#usage-statistics) optionally persist daily
totals by quiz and question, including quiz IDs and question excerpts.
See [retention settings](../operations/DEPLOY.md#13a-data-protection).

A student’s tab stores a resume token in `sessionStorage` for both live and
practice games. The presenter’s browser can store the name as entered in
`localStorage`. The control URL contains the presenter token and room ID. It can appear in
browser history or on a shared screen.

The [export settings](../../README.md#quiz-json-format) control which individual
records accompany the summary. With `recordResults: "named"`, the server
freezes consent at game end and sends names and final scores for those who
agreed. The control window generates the CSV in the browser. During play,
`question_results` already sends presenters participant IDs, names and
answers, even when the export is aggregate.

A quiz that sets `recordResults` to `"all"` is a graded one, and records
without asking: every participant's name, each answer they gave and the points
it scored. The join page says so above the name field, before anybody joins. In a
live quiz the reminder then stays on the page. In a student-driven exam it is hidden while a
question is open, and is back while the student waits for the results. The records are kept per room
(`Room.resultRecords`), apart from the participants, because a participant
whose connection dropped is purged after `DETACHED_RETENTION_MINUTES` and must
not vanish from a grade sheet; they are capped relative to the room's peak
attendance, an eviction is reported in the export, and they go with the room.
The presenter is sent them only once the game has ended
(`Room.getIndividualResults()`). In the CSV a free-text answer that starts
with `=`, `+`, `-` or `@` is prefixed with an apostrophe, so that a
spreadsheet does not read a participant's answer as a formula. Names are unique
in such a room (`Room.isNameTaken()`), which also means that a join attempt
tells anybody holding the room code whether a given name is in use — and
proves only that a name is used once, not who typed it.

Two further options limit what a participant is *sent*, not merely shown.
With `leaderboard` set to `"rank-only"` or `"none"`, the messages that carry
the leaderboard to participants carry only their own standing instead
(`standingsFor()` in server.js is the one place that decides this); the
presenter still gets the leaderboard. `showCorrectAnswers` adds the correct
answer to a participant's feedback, which without it never carries it; the
feedback is only sent once the question has closed.

### 11a. Student-driven exams

**Invariant: no student is sent anything about a correct answer before every
student's exam has ended.** The server does not even compute points until
then (`Room.finishExam()`), and `game_ended` is the only message that carries them.
Neither the control window nor the slide receives answers or scores while the exam
runs. Students are never sent a question's place in the quiz file, its `number` or its `after`.

`apps/server/test/exam.test.js` checks this on every message to every
student in every test, also while students send random messages. A new message or field has
to be added to its list (`KNOWN_FIELDS`), after making sure that it says nothing about a correct answer.

The results file (CSV) contains the date and time the exam started, and its number of minutes,
including extra time that everybody was given. It leaves out each student's order, when they
answered, connection losses, and extra time given to single students.
The threats and countermeasures are listed in
[EXAM-MODE.md](../decisions/EXAM-MODE.md#5-security).

---

## 12. Known gaps and residual risks

| Gap | Consequence | Status |
|---|---|---|
| Anyone can open rooms | Rooms and render capacity can be occupied up to the per-address limits; a flood from many addresses can make room creation answer "busy" (running lectures are unaffected) | Needs lecturer identities: a product decision |
| Presenter token in the control window's URL | Visible on a shared screen and in browser history | [Proposed cookie](../decisions/PRESENTER-TOKEN.md#3-proposed-change) |
| Child mode is not a hard boundary | A worker exploit that defeats Node's permission model has the (hardened) privileges of the process that started it. The backend's include loopback access and read access to the quiz files; the helper's include outgoing network access and its copy of the practice quizzes | Socket mode (DEPLOY.md §11c) closes it |
| An exam is only in memory | A restart or crash loses all answers of a running exam | Accepted: storing them would keep names and graded answers on the server. Do not restart during exams ([UPDATE.md](../operations/UPDATE.md)); have a plan B |
| A name is only typed | In a graded quiz or an exam, somebody can join under another name, or twice before the start | Needs supervision; the lecturer sees all names, and lets in whoever comes after the start |
| Students talk | Orders of their own make copying harder, not impossible; a group that takes an exam first can tell the next | Supervision; different questions per group |
| Decks on other origins | The component renders quiz markup under the deck's own policy | Outside Quizzy's control |
| One process holds every room | A bug in Quizzy's own code can still affect every lecture | Mitigated by validation and the stay-up policy (§8) |
| Loopback is trusted for `X-Forwarded-For` | Any local process can choose its rate-limit bucket | Accepted; it buys nothing beyond the limits |
| Known advisories | None (`pnpm audit`, 2026-12-26) | CI fails on new high or critical ones (§10) |

---

| Topic | Details in |
|---|---|
| Components and data flow | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Presenter token and its planned cookie | [PRESENTER-TOKEN.md](../decisions/PRESENTER-TOKEN.md) |
| Participant resume tokens | [PARTICIPANT-REATTACH.md](../decisions/PARTICIPANT-REATTACH.md) |
| Deployment, systemd units, limits | [DEPLOY.md](../operations/DEPLOY.md) §3, §10–§13 |
| Security updates of Ubuntu, Node.js and Caddy; advisories to follow | [UPDATE.md](../operations/UPDATE.md) §5a, §5b |
| Render sandbox implementation | `apps/server/src/render-sandbox.js`, `render-worker.js` |
