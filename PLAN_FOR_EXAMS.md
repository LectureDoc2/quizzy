# Plan: exam mode

Status: agreed design, not implemented. Two parts of it were split off and
built first:

- **shuffled multiple-choice options**: a question with `"randomOrder": true`
  shows every participant its options in an order of their own, in every mode.
  Without it, the options keep the order as written;
- **estimation bands** set by the author (`bands`), which graded quizzes
  require.

This plan builds on both.

## 1. Why

A graded quiz (`"recordResults": "all"`) runs in lockstep. The lecturer moves
the whole room from question to question, so a student can copy a neighbour's
screen or ask "what did you pick for this one?". An exam should make that
pointless:

- Every student gets the questions in their own random order. No two students
  share an order, as far as the number of questions allows.
- Every student moves on at their own pace. The server moves them on, not the
  lecturer.
- Nobody can go back.
- Exams have the same question types and record the same data as a graded
  quiz.

Decisions taken:

- **No feedback during the exam.** Scores, verdicts and correct answers are
  shown only after the exam has ended for everybody. Each of them, if shown
  earlier, would pass the answer on to the students who get that question
  later. So would a change of rank: a rank that moves after an answer is a
  verdict too.
- **Options are always shuffled per student.** An exam accepts a
  multiple-choice question only if it sets `"randomOrder": true`; one without
  it, or with `false`, is refused. The author has to state it, rather than the
  exam turning it on silently, because an option such as "all of the above"
  makes no sense shuffled: stating it is the moment to rephrase such options.
  Ordering items are shuffled per student as well.
- **Self-paced.** The lecturer starts the exam once everybody has joined. After
  that, joining is possible **only with the lecturer's approval**.
- **The pause between questions.** There is no correct answer to show during the
  exam. After each answer the student sees "Answer recorded, question 4 of 12",
  with a *Next question* button. The server sends the next question after at
  most 30 s (`examPauseSeconds`, 0–30, default 30). A student can take a short
  break this way but cannot stop the exam.

Effort: about as much as practice mode and graded mode together. Roughly
2,500–3,500 changed lines including tests and documentation, in four PRs
(§9).

## 2. An extra page? No, the existing pages

The join page already has both halves of the exam flow:

- the **graded join flow**: unique names, the "everything is recorded" notice,
  resume tokens, removal by the lecturer;
- the **server-driven practice flow**: the server closes questions and advances
  the game, there is a countdown screen with a skip button, and a final summary.

A separate page would duplicate the connection, reconnect, rendering and i18n
code of `quiz-client.js`.

The structural change is on the server. `Room` assumes **one current question
for the whole room**: `currentQuestionIndex`, `currentAnswers`, `currentOrder`
and one `questionTimer`. An exam needs that state **per participant**: a
*lane*. So:

- `join.html` + `quiz-client.js` get an exam branch, as they have one for
  practice.
- `control.html` + `quiz-control.js`: during the exam, a progress panel takes
  the place of the "current question" panel.
- The `<ld-quiz>` component stays unchanged. Its lobby shows only the QR code
  and the participant count.

## 3. Quiz format

```json
{ "title": "…", "mode": "exam", "showCorrectAnswers": true, "secret": "…",
  "questions": [ … ] }
```

- `mode`: `"live"` (default) or `"exam"`. In an exam:
  - `recordResults` is `"all"`. Leaving it out means "all"; any other value is a
    validation error with a hint.
  - `leaderboard` is ignored during the exam. Participants get only their own
    score, and only at the end.
  - `showCorrectAnswers: true` means "show a review of every question once the
    exam has ended".
  - Estimation questions need `bands`, as in graded quizzes. A rank among
    estimates given at different times would mean nothing.
  - Every question needs a `timeLimit` (validation error otherwise). The server
    must be able to close every question.
  - Every multiple-choice question needs `"randomOrder": true` (validation
    error otherwise, also for `false`). Error text, for example: "question 3:
    a multiple-choice question in an exam needs "randomOrder": true, so that
    every student sees its options in an order of their own. First rephrase any
    option that refers to the others by position, such as "all of the
    above"." The authoring check's warning about such options then covers
    every multiple-choice question of an exam.
- Validator warnings (`quiz-authoring-advice.js`):
  - fewer than 5 questions (fewer than 120 orders);
  - no `secret`.
- The practice catalog **refuses** exam quizzes (`practice-catalog.js`), so an
  exam cannot be rehearsed by accident.

## 4. Server

### New module `packages/server/src/exam.js`

- `distinctOrders(n)`: a per-room generator of question orders.
  - Uses `crypto.randomInt`, not `Math.random`: V8's generator state can be
    recovered from a few of its outputs.
  - Remembers the orders already handed out and draws again on a repeat, with
    a bounded number of tries.
  - For n ≤ 7 (at most 5,040 orders) it draws from the orders not yet used, so
    no order repeats before all n! have been handed out. After that, orders
    repeat evenly.
  - Pure functions with an injectable random source, like `ordering.js`.
- `class ExamLane`, one per participant:
  - `order`: the authored question indices in the order this student sees
    them;
  - `position`: where the student is in that order;
  - `state`: `question` | `pause` | `finished`;
  - the open question's `startedAt`, `answer`, `timer` and `pauseTimer`;
  - its option order (multiple-choice) or item order (ordering).
  - Answers are stored in **authored** indices, as live rooms already do.

### Refactoring `rooms.js`

- Pull the scoring of one answer out of `scoreQuestion()` into a pure
  `scoreAnswer(question, answer)` in a new `scoring.js`. The live ranking of
  estimates without bands stays in `Room`.
- Generalise answer validation to `validateAnswerFor(question, shownOrder,
  answer)`, used by `Room` and by the lanes.
- Generalise `getPublicQuestion()` and `getExpectedAnswer()` to take the
  question and the shown order.
- Generalise `recordQuestionStatistics()` to take a list of answers. An exam
  builds its per-question statistics from `resultRecords` when it ends; there
  is no single moment at which a question closes for everybody.

### How an exam room behaves

- **Lobby.** Joining works as in a graded quiz (unique names, the notice). The
  control view lists every name with *Remove*, so the lecturer can check the
  sign-ups before starting.
- **`start_game`.** Creates a lane for every participant, present or detached.
  Each lane has its own order and its own first question.
- **Joining after the start.** The presenter gets `admission_requested`. The
  student waits on an "Asking the lecturer to let you in" screen.
  - *Admit* creates a lane.
  - If the name belongs to an existing seat (a lost phone, a closed tab),
    *Admit* **continues that seat**: same lane, same position, the clock not
    reset. It never starts the exam afresh.
  - *Refuse* tells the student.
  - Pending requests are capped per room (e.g. 50) and validated like any name.
  - This replaces the graded quiz's "removing frees the name" path.
- **The question timer.** One per lane, on the server: the question's
  `timeLimit`, counted from when the question was sent.
  - It keeps running while the student is disconnected.
  - An answer closes the question at once. An exam takes no changed answers:
    they would only help a student who first rushes through and then
    reconsiders.
  - A missed question scores 0.
- **The pause between questions.** At most `examPauseSeconds`; `exam_next`
  skips it. While the student is disconnected, the lane **waits in the pause**,
  as a practice game does, so a dead phone costs at most the open question. The
  lecturer sees "offline" next to the name, and *End exam* bounds every pause.
- **No going back.** There is no message for it. In an exam, `submit_answer`
  must carry `position`, and an answer whose position is not the lane's open
  question is refused. This also stops an answer for question k from landing
  on question k+1 just after it opened.
- **The end.**
  - The exam ends when every lane has finished. Detached lanes are included:
    their question timers keep running.
  - The lecturer's *End exam* (`end_game`) ends it at once. Open questions
    close, and an unanswered question scores 0.
  - Then `game_ended` goes to each student, with their own score, plus the
    review if `showCorrectAnswers` is set.
  - Statistics and `individualResults` go to the presenter, as for a graded
    quiz.
- **Accepting short answers afterwards.** Once the exam has ended, the control
  view shows the answer groups of each short-answer question, with *Accept* and
  *Undo*.
  - This re-scores `resultRecords`. It uses the grouping and `normalizeAnswer`
    of `setAnswerAccepted()`, applied to records instead of `currentAnswers`.
  - Students who are still connected get their new score.
- **Timers.** Every timer callback is wrapped in `try`/`catch`, like
  `Room.startQuestion()` and `schedulePracticeAdvance()`. All of them are
  cleared in `endGame()` and when the room is removed.

## 5. Protocol (additive; `PROTOCOL_VERSION` stays)

- **Server → participant:**
  - `question` gains `exam: true`. Its `questionIndex` is the **position in
    this student's sequence**, never the authored index. With the authored
    index, "what did you answer for #7?" would be easy to coordinate. It also
    carries `timeRemainingMs`, not a timestamp.
  - `results` in an exam is `{ exam: true, position, totalQuestions,
    advanceInMs }`, with **no** feedback, verdict or score.
  - `exam_finished`: this student's lane is done; they wait for the end.
  - `admission_pending` / `admission_refused`.
  - `game_ended` carries `{ score, maxScore, review? }`.
- **Participant → server:** `exam_next`, and `submit_answer.position`.
- **Server → presenter:**
  - `exam_progress`, at most once a second: per participant `{ id, name,
    position, total, finished, connected }`;
  - `admission_requested`.
- **Presenter → server:** `admit_participant` / `refuse_participant`, and
  `accept_answer` after the end.

The control view **never shows question texts or answers during an exam**. It
is often on the projector.

## 6. Security

| Threat | Countermeasure |
|---|---|
| Answer passed on by a student who has already had the question | No verdict, score, rank or correct answer before the exam ends for everybody. `leaderboard` is ignored, because a change in rank is a verdict too |
| "Question 7, answer B" | Positions instead of authored indices; options and items shuffled per student (an exam refuses a multiple-choice question without `"randomOrder": true`); a distinct question order per student |
| Predicting other students' orders | `crypto.randomInt`. Orders are never sent ahead: a student only ever holds their current question |
| A second seat to preview the questions | Entry closes at the start; later joins only with the lecturer's approval; unique names; every seat that answered anything stays in the export (visible evidence) |
| Restarting the exam by losing the resume token | A re-admitted name continues its lane; nothing ever resets a lane |
| Stopping the clock | Question timers run on the server and keep running while the student is disconnected. Only the pause between questions waits, bounded by *End exam* and shown to the lecturer |
| Late or replayed answers, going back | Server-authoritative state per lane; `position` must match; an answer after the deadline is refused |
| Answers in the deck | Authoring advice warns about an exam without a `secret`. The documentation says an exam must be embedded **encrypted**, with a strong password: the deck may be published before the exam |
| Rehearsing the exam in practice mode | The catalog refuses `mode: "exam"` |
| Answers on the projector | The control view shows progress only, until the end |
| Denial of service through many lanes | Lanes are bounded by participants, which the existing per-address and per-room caps bound; admission requests are capped; one timer per lane |

**Residual risks** (go into SECURITY_ARCHITECTURE.md §12):

- Students can still talk about a question in words ("the TCP one").
- A student's identity is a typed name; Quizzy does not check who holds the
  phone.
- **Everything lives in memory.** A server restart or crash during an exam
  loses the exam. UPDATE.md must say not to restart during exams. The
  documentation must say that an exam with legal weight needs a fallback.

## 7. Privacy

This goes into the documentation's privacy section, the README and DEPLOY.md
§13a.

- **What is recorded:** the same as for a graded quiz: the name, and every
  answer (in authored terms) with its points. Exam mode adds nothing to the
  export: **no per-student question order, no timestamps, no connection
  history**. Those would be behaviour monitoring that grading does not need.
  While the exam runs, "offline" is shown to the lecturer only, and is not
  stored.
- **The join page** says, before the name field, that this is an exam, that
  name and answers are recorded for grading, and that the results appear after
  the exam. It also says whether the correct answers will be shown.
- **Retention is unchanged:** in memory only, exported after the end, kept for
  `ENDED_ROOM_RETENTION_MINUTES`.
- **The review at the end** goes only to its own student.

## 8. Critical files

- `packages/server/src/rooms.js`: `Room` state, `scoreQuestion`,
  `validateAnswer`, `getPublicQuestion`, `getExpectedAnswer`,
  `recordQuestionStatistics`, `setAnswerAccepted`
- `packages/server/src/server.js`:
  - the handlers for `start_game`, `join_room`, `submit_answer`, `end_game` and
    `accept_answer`;
  - `endGame` and `handleDisconnect`;
  - `schedulePracticeAdvance`, the pattern for lane timers.
- `packages/server/src/ordering.js`: `shuffledOrder`, `randomPermutation`,
  `invertOrder`, `isPermutation`
- `packages/server/src/quiz-validator.js`, `quiz-authoring-advice.js`,
  `practice-catalog.js`
- `packages/server/web/js/quiz-client.js`, `js/quiz-control.js`,
  `locales/*.json`
- New: `packages/server/src/exam.js`, `packages/server/src/scoring.js`

## 9. Stages, one PR each

1. **Server core.**
   - Code: `exam.js` (orders, lanes), the `scoring.js` refactor, validator and
     authoring advice, the catalog refusal, and the protocol and handlers in
     `server.js`.
   - Tests: a new `exam.test.js`, `rooms.test.js`, `quiz-validator.test.js`;
     coverage 100 %.
2. **Join page.**
   - The exam branch in `quiz-client.js`: the question with the time left; the
     "answer recorded" pause with *Next*; waiting for admission; finished and
     waiting; the final score and review. Texts in `locales/de.json` and
     `en.json`.
   - Tests: phone-layout walkthrough steps (`test/browser/phone-layout.js`)
     and a browser test `exam.test.js`. Look at the screenshots.
3. **Control view.** The progress panel, admission requests, *End exam*, and
   accepting short answers and the export after the exam.
   `control-view.test.js`.
4. **Documentation.**
   - For authors: `documentation.html` (with JSON snippets),
     `quizzy-system-prompt.md`, and the README's quiz format and protocol.
   - The rest: ARCHITECTURE.md ("An exam: one lane per student"),
     SECURITY_ARCHITECTURE.md, DEPLOY.md §13a, and UPDATE.md (no restarts
     during exams).

## 10. Verification

- `pnpm test`: unit tests for
  - distinct orders: for small n, all n! orders are handed out before any
    repeats;
  - mapping shuffled answers to authored indices;
  - refusing an exam with a multiple-choice question that lacks
    `"randomOrder": true` or sets it to `false`;
  - refusing a wrong `position`;
  - timers that run while a student is detached;
  - continuing a lane on re-admission;
  - no feedback field before the end;
  - the automatic end once all lanes have finished;
  - the export's contents.

  Coverage stays at 100 %, and the documentation snippets are checked.
- `pnpm test:browser`: the phone walkthrough of the exam screens in Chromium
  and WebKit. Look at the screenshots in `test-results/phone-layout/`.
- By hand:
  - Open an exam quiz and join with three tabs. Check that the question orders
    and option orders differ.
  - Answer a question and skip the pause. Drop a tab in the middle of a question
    and come back: the clock kept running.
  - Try a late join, admit it, and check that it continues the old lane.
  - End the exam. Check the review and the CSV.
  - Check that the control view showed no question text before the end.
