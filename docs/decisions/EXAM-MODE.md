# Student-driven exams: Decision Record

How a student-driven exam (`"mode": "exam"`) works, and why it works that way.

**Status: implemented (2026-12-23).** This replaces the plan that stood here
before. §10 lists where the result departs from it. For how to write and run an exam, see
[the documentation page](../../apps/web/src/documentation.html#student-driven-exam);
for the quiz format and the messages, the [README](../../README.md#student-driven-exams).

---

## 1. Two kinds of exam

| | Lecturer-driven | Student-driven |
|---|---|---|
| Quiz file | `"recordResults": "all"`, `"leaderboard": "none"` | `"mode": "exam"`, `"examMinutes": 45` |
| Who moves on | The lecturer, everybody at once | Every student, alone |
| Order of the questions | As written | Each student's own |
| Time | Per question | For the exam as a whole |
| Right or wrong | After each question | Once everybody has finished |

The lecturer-driven exam is a live quiz with safeguards. It has a weakness no
setting removes: everybody sees the same question at the same time, so a glance at
the neighbour's screen helps. A student-driven exam takes that away.

## 2. Decisions

- **One way.** A student gets one question at a time and can change the answer until
  they move on. Then it is final. Students who could go back would have to be shown an overview,
  and could collect answers for the questions they skipped.
- **One time limit.** `examMinutes` counts for everybody from the moment the
  lecturer starts the exam. How to divide it is up to the student. Whoever comes later gets
  what is left.
- **The order is random within constraints.** A question may give away the answer
  to another. So a question can have a `number`, and another one can name it in
  `after`: "at some point after", not "right after". Together that is a partial order, and
  every student gets a random order that respects it.
- **An exam ends** when the student ends it (after a confirmation), when the time is
  up, or when the lecturer ends or removes it. **It never opens again.**
- **Results come last.** Nothing that says whether an answer is right leaves the
  server before every student's exam has ended (§5).
- **Leaving is final.** Whoever has ended can wait for the results or press
  *Leave*. Whoever leaves gets neither score nor correct answers. A lost connection, a
  locked phone or a reload is not leaving: the student comes back to the same exam.
- **What students see at the end** follows the quiz file: always their own score, and
  with `"showCorrectAnswers": true` also their answers and the correct ones.
- **Strict settings.** An exam rejects what it would otherwise ignore: a `timeLimit` above 0, a leaderboard,
  another `recordResults`. An author who writes `"leaderboard": "complete"` expects
  one, and finds out before the exam that there is none.
- **Multiple choice has to be defensible.** A question scores all points or none. So
  `"randomOrder": true` and at least one correct option are required. The authoring check
  warns about more than 5 options, 4 of 4 correct options, and 5 options unless 2 or 3 are correct.
- **Existing quizzes do not change.** Everything needs `"mode": "exam"`.

## 3. How it is built

`Room` assumes one open question for everybody. An exam needs that state per
student: a **lane**. `Exam` ([exam.js](../../apps/server/src/exam.js)) holds the lanes:

- `order`: the authored question indices in this student's order;
- `position`: where they are in it;
- `shown`: the order in which the options of each question were shown, drawn once;
- `answers`: by authored index, in authored terms, as everywhere on the server;
- `endedBy`: `student`, `time`, `lecturer`, or `null` while it runs.

`exam.js` knows neither sockets nor names, and computes no points. `Room`
([rooms.js](../../apps/server/src/rooms.js)) keeps the seats, and scores the
answers when the exam is over. `server.js` passes the messages. The logic of a single
question (what students are sent, what an answer may look like, how it is scored) is in
[questions.js](../../apps/server/src/questions.js), shared by live quizzes and exams.

**Orders** ([question-order.js](../../packages/quiz-core/src/question-order.js)) come from
`crypto.randomInt`: the state of `Math.random` can be worked out from a few of its results.
With few possible orders they are dealt like cards, all of them before one repeats. With
many, an order that somebody has already is drawn again.

**Saving.** The page sends every change (`exam_answer`), half a second after the
last one at the latest; moving on and ending carry the answer along. The server confirms with
`exam_saved` and the page shows it. While the connection is gone, the student can go on
working on the open question; the answer is sent when it is back. Two seconds before the end the page
sends what is there, so that the last answer does not lose a race with the clock.

**Time.** One timer per room waits for the next lane whose time is up. Messages
carry the time *left*, never a clock time, since phones' clocks are wrong. The
server's clock decides: an answer after the deadline is refused.

**Extra time** is set as a total, not added, so that a slip can be corrected and a
repeated message changes nothing. It can be set for one student or for all,
before and during the exam. Taking time back cannot end anybody's exam on the spot,
and new time cannot reopen one: before a change, the server ends every lane whose
time is up, even if the timer has not fired yet. A student's extra time counts towards
the longest exam (10 hours) only while they are working or waiting for the start.

## 4. Joining, coming back, leaving

- **Before the start**: as in a graded quiz. Names are unique and the control window lists them.
- **After the start** everybody needs the lecturer's approval, who sees what it would
  mean:

  | Request | Letting them in |
  |---|---|
  | A new name | A new lane, with the time that is left |
  | A name whose student has no connection | Continues that lane |
  | A name whose student is connected | Continues it, and disconnects the other device. The control window warns: this may be somebody else |
  | A name whose exam has ended | Only gets to see the results |
  | A name whose student has left | Refused without asking |

  The lecturer agrees to what is on the screen: if it has changed in the meantime,
  nothing happens. At most 50 people can wait, and 1000 can take part.
- **The same tab** comes back by itself with its resume token, without approval, as
  long as the exam runs, and while waiting for the results. Unlike in a live quiz, this does not end
  after `DETACHED_RETENTION_MINUTES`.
- **Removing** somebody ends their lane without results. Their answers stay in the results file,
  marked. If the name is let in again, it starts from the beginning: removing is
  for a stranger under somebody's name, not for a broken phone.

## 5. Security

**The rule: no student gets to see anything about a correct answer before every student's exam
has ended.** It does not depend on the page hiding something:

- Until the exam is over, no points are computed at all, not even for the server's own use. There
  is no score that could end up in a message by mistake.
- `game_ended` is the only message with a score or a correct answer, and is
  sent only when `Exam.isOver()` holds: every lane has ended *and* nobody could still be let in
  for the first time.
- The tests listen to every message to every student, in every test, and fail if
  one contains a correct answer, or any field that is not on a list of known ones, while the exam runs
  (`KNOWN_FIELDS` in `apps/server/test/exam.test.js`). One of them has twelve students send random
  messages of every kind, the lecturer's included.

| Threat | Countermeasure |
|---|---|
| A finished student tells the others what was right | They do not know: no verdict, score, rank or correct answer before the end |
| "What did you pick for question 7?" | Question numbers follow each student's own order, so the same number can be a different question. The page is never sent the authored index, `number` or `after` |
| "Take answer B" | Options and items are in an order of each student's own, without letters |
| Working out somebody else's order | `crypto.randomInt`; the page only ever holds the open question |
| Ending early to see the answers, and passing them on | Answers wait for the last student, extra time included |
| Ending, then joining again for a second try | The name is known: its exam has ended. A new name needs the lecturer's approval, who sees that it is new |
| Joining as somebody else | Names are unique; taking over a seat needs approval, with a warning while its student is connected |
| Going back, or answering late | The server keeps the position. A message for another position is not applied; after the deadline it is refused |
| Stopping the clock by pulling the plug | The time runs on the server, for everybody |
| Acting as the lecturer | Only the holder of the presenter token can start, end, extend, admit or accept |
| Reading the answers in the slides | Encrypt the quiz. The check warns if there is no `secret` |
| Rehearsing the exam in practice mode | The practice catalog refuses exams |
| Answers on the projector | The control window shows progress and names, no questions, answers or scores, and is not sent any before the end. The slide shows only the QR code and the number of participants |
| Exhausting the server | Seats and requests are capped; one timer per room; progress is sent at most twice a second |

What remains:

- **Students can talk**, and can describe a question in words.
- **A name is typed.** Quizzy does not know who holds the device, or what else runs
  on it. An exam needs supervision.
- **A second seat.** Somebody who joins twice before the start, under an invented name, sees two orders and
  can use one seat to look ahead. The lecturer sees the extra name; it stays in the results file.
- **Two groups, one exam.** Whoever takes it first can tell the others.
- **The expected length** of a short answer is shown, as in a live quiz.
- **Everything is in memory.** If the server restarts, the exam is lost. An exam that matters
  needs a plan B. Storing exams on disk was left out: it would mean keeping names and graded answers
  on the server, with everything that follows for data protection.

## 6. Privacy

The results file contains what a graded quiz's does: name, answers and points. It
deliberately contains neither the student's order, nor when somebody answered, nor
connection losses, nor which student had extra time: grading does not need them, and extra time may say
something about a student's health. The file does say when the exam started, and its number of minutes
includes extra time that everybody was given. The control window shows progress, connection and extra time while the room exists.

A finished exam is kept for at least 90 minutes after the last connection has closed
(`ENDED_ROOM_RETENTION_MINUTES` if that is longer), so that a closed laptop does not
cost the results. A live quiz is kept for 15 minutes.
An open control window is a connection too: while it is open, names and answers stay, though
never beyond 12 hours after the exam was started. That limit is also why an exam
takes at most 10 hours, extra time included.

## 7. After the exam

The control window lists the answers to every short-answer question. *Accept* works as during a
live quiz: everybody who gave the answer gets the points, the results file changes, and
students who are still there see their new score, with a note that it was revised.

## 8. What was considered and left out

- **An overview with free navigation**: see §2.
- **A time limit per question**, as the plan had it: it hurries slow readers, and a student who loses
  the connection loses the question.
- **A pause between questions**: with one time limit there is nothing to pause.
- **Letting single students see their results early**: this is exactly what must not happen.
- **Partial points** for multiple choice: not asked for, and it would make an exam's scores differ from a
  live quiz's.

## 9. Tests

| What | Where |
|---|---|
| Orders, constraints, circles | `packages/quiz-core/test/question-order.test.js` |
| Rules for the quiz file, advice | `packages/quiz-core/test/quiz-validator.test.js`, `quiz-authoring-advice.test.js` |
| Lanes, time, joining, results, messages, leaks | `apps/server/test/exam.test.js` |
| Both pages in a browser, against a real server | `apps/web/test/browser/exam.test.js` |
| Every screen on six phone sizes, in Chromium and WebKit | `apps/web/test/browser/phone-layout.js` |

## 10. Departures from the plan

- One time limit for the exam instead of one per question, and therefore no pause between questions
  (`examPauseSeconds`).
- Answers can be changed until the student moves on.
- Order constraints (`number`, `after`) are new.
- Students can end their exam early, and leave.
- Extra time is new.
- A finished exam is kept longer than a finished live quiz.
- The number of seats is limited as such. The plan relied on the limits per address, but a
  seat stays when its connection goes.
- It was built and documented as one change rather than four, so that no state in between
  is documented wrongly.
