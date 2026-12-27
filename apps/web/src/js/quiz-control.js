import { PROTOCOL_VERSION } from "@lecturedoc2/quizzy/protocol";
import { groupAnswers } from "@quizzy/core/short-answer.js";
import { el, copyText, download, send, socketUrl } from "./dom.js";
import { button, confirmDialog } from "./confirm-dialog.js";
import { ExamControl } from "./exam-control.js";
import { fillQuizMarkup, pageElement } from "./quiz-markup.js";

/** How long joins and leaves are collected before the list is asked for again. */
const PARTICIPANTS_REFRESH_MS = 300;

class QuizControl {
  constructor() {
    this.ws = null;
    this.presenterToken = null;
    this.roomId = null;
    this.roomState = null;
    this.currentQuestion = null;
    this.advancePending = false;
    this.statistics = null;
    // Ids of participants whose connection dropped and who may still come
    // back. They keep their place on the leaderboard, marked as reconnecting.
    this.reconnectingIds = new Set();
    // Everybody the server lists, as `participants_list` last said. Shown
    // only in a quiz that records all answers; see renderParticipants().
    this.participants = [];
    this.participantsRefresh = null;
    // Ids of those who are out of the quiz for good -- removed by the
    // presenter, or gone longer than they can reconnect -- but still listed in
    // a graded quiz. The last leaderboard the server sent may still name them.
    this.goneIds = new Set();
    // When the open question's time limit closes it, by this page's clock;
    // null when no question is open or it has no limit.
    this.questionDeadline = null;
    this.countdown = null;
    // When the room closes at the latest, by this page's clock.
    this.roomDeadline = null;
    this.roomCountdown = null;
    // Only in a student-driven exam; see exam-control.js.
    this.exam = null;
  }

  /** A student-driven exam: no question of the whole room, and no scores until the end. */
  get isExam() {
    return this.roomState.exam !== undefined;
  }

  /** The quiz's options, as the server applies them. */
  get options() {
    return this.roomState.options;
  }

  /**
   * A quiz that records name and every answer of every participant. An exam does
   * too, but has a list of its own.
   */
  get graded() {
    return this.options.recordResults === "all" && !this.isExam;
  }

  /**
   * Ask for the list of participants again, soon. Only a graded quiz shows
   * the list; a hall joining at once asks once, not once per join.
   */
  refreshParticipants() {
    if (!this.graded || this.participantsRefresh) return;
    this.participantsRefresh = setTimeout(() => {
      this.participantsRefresh = null;
      send(this.ws, { type: "get_participants" });
    }, PARTICIPANTS_REFRESH_MS);
  }

  init() {
    const urlParams = new URLSearchParams(window.location.search);
    this.roomId = urlParams.get("room");
    const providedToken = urlParams.get("token");

    // Both are required: there is no session listing to fall back on, by
    // design -- this application has no administrator and no way to enumerate
    // rooms. Without a room id there is nothing this page can do.
    if (providedToken && this.roomId) {
      this.presenterToken = providedToken;
      this.connectControl();
    } else {
      this.renderLogin();
    }
  }

  /**
   * There is nothing useful this page can do without a room id and a token.
   *
   * The old password form hashed the password and offered it as a presenter
   * token, which could never match: tokens are derived from the presenter name
   * plus the quiz, not from a password. Rather than leave a login that cannot
   * succeed, say plainly where the control window comes from.
   */
  renderLogin() {
    const content = pageElement("content");
    const card = el("div", "card login__container");
    card.append(el("h2", null, "Open this window from your slides"));
    card.append(
      el(
        "p",
        null,
        "The control view is opened by the quiz on your slide deck, which passes " +
          "the session details along. Open it from there; if you closed this " +
          "window, use the same presenter name to reattach.",
      ),
    );
    content.replaceChildren(card);
  }

  connectControl() {
    this.ws = new WebSocket(socketUrl());

    this.ws.onopen = () => {
      send(this.ws, {
        type: "control_connect",
        protocolVersion: PROTOCOL_VERSION,
        presenterToken: this.presenterToken,
        roomId: this.roomId,
      });
    };

    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      this.handleMessage(msg);
    };

    // Nothing in the view works without the socket, so it goes, and the
    // timers that update it stop. The last error stays above it: often the
    // reason the server closed the connection. (A failed connection fires
    // `error` and then `close`; `close` says it all.)
    this.ws.onclose = () => {
      clearInterval(this.countdown);
      clearInterval(this.roomCountdown);
      clearTimeout(this.participantsRefresh);
      this.exam?.stop();
      pageElement("content").replaceChildren(
        el("div", "error", "Connection lost. Please refresh to reconnect."),
      );
    };
  }

  handleMessage(msg) {
    switch (msg.type) {
      case "control_connected":
        this.roomState = msg;
        this.currentQuestion = msg.question;
        this.renderControl();
        this.setDeadline(msg.timeRemainingMs);
        this.updateAnswerCount(msg.answerCount, msg.participantCount);
        this.setRoomDeadline(msg.closesInMs);
        // Which of the people on the board are away right now; the board
        // itself does not say, because participants receive it too. An exam
        // has a list that says so, and is about to be sent it.
        if (!this.isExam) send(this.ws, { type: "get_participants" });
        // Reopening the control view after the quiz finished should still
        // offer the export.
        if (msg.state === "ended") {
          send(this.ws, { type: "export_results" });
        }
        break;

      case "game_started":
      case "question_started":
        this.advancePending = false;
        this.roomState.state = "question";
        this.roomState.closing = false;
        this.roomState.currentQuestionIndex = msg.questionIndex;
        this.currentQuestion = msg.question;
        this.setDeadline(msg.timeRemainingMs);
        // Nobody has answered the new question yet; the previous question's
        // count would otherwise stay until the first answer arrives.
        this.updateAnswerCount(0, this.roomState.participantCount);
        this.updateControlUI();
        this.renderCurrentQuestion();
        break;

      // The question takes no more submissions, but the server still waits for
      // answers on their way; `question_results` follows.
      case "question_closing":
        this.roomState.closing = true;
        this.setDeadline(null);
        this.updateControlUI();
        break;

      case "question_results":
        this.roomState.state = "results";
        this.roomState.leaderboard = msg.leaderboard;
        this.setDeadline(null);
        this.updateControlUI();
        this.renderResults(msg);
        this.refreshParticipants(); // the scores have changed
        break;

      case "exam_started":
        this.setRoomDeadline(msg.closesInMs);
        break;

      case "exam_progress":
        this.exam.update(msg);
        break;

      case "answer_count":
        this.updateAnswerCount(msg.count, msg.totalParticipants);
        break;

      case "participant_joined":
      case "participant_left":
        // `detached` marks a dropped connection that may come back; a
        // participant_left without it (a kick) is final, and a
        // participant_joined -- first join or rejoin -- means present.
        if (msg.type === "participant_left" && msg.detached && !this.isExam) {
          this.reconnectingIds.add(msg.participantId);
        } else {
          this.reconnectingIds.delete(msg.participantId);
        }
        this.roomState.participantCount = msg.count;
        this.roomState.reconnectingCount = msg.reconnecting;
        this.updateParticipantCount();
        this.renderLeaderboard();
        this.refreshParticipants();
        break;

      case "participants_list":
        this.participants = msg.participants;
        // `left` is somebody who is gone for good and only still listed for
        // the record they left (a graded quiz); they are not coming back.
        this.reconnectingIds = new Set(
          this.participants.filter((p) => p.connected === false && !p.left).map((p) => p.id),
        );
        this.goneIds = new Set(this.participants.filter((p) => p.left).map((p) => p.id));
        this.roomState.reconnectingCount = this.reconnectingIds.size;
        this.updateParticipantCount();
        this.renderLeaderboard();
        this.renderParticipants();
        break;

      case "game_ended":
        this.roomState.state = "ended";
        this.roomState.leaderboard = msg.leaderboard;
        this.setDeadline(null);
        this.statistics = msg.statistics;
        this.updateControlUI();
        this.renderLeaderboard(msg.leaderboard);
        this.renderExportPanel();
        this.renderParticipants(); // nobody can be removed any more
        this.renderShortAnswers();
        break;

      case "results_export":
        this.statistics = msg.statistics;
        this.renderExportPanel();
        this.renderShortAnswers();
        break;

      case "error":
        this.showError(msg.message);
        break;
    }
  }

  renderControl() {
    const content = pageElement("content");
    // This template is a fixed skeleton: it interpolates nothing. Every dynamic
    // value is written afterwards via textContent, so no data -- neither the
    // lecturer's nor a participant's -- is ever parsed as markup here.
    content.innerHTML = `
      <div class="card control__container">
        <div class="control__header">
          <h2 id="quiz-title"></h2>
          <div class="room-info">
            <span><span id="room-label"></span> <span id="room-lifetime" class="room-info__lifetime"></span></span>
            <span class="participant-count">Participants: <span id="participants"></span><span id="participants-reconnecting" class="participant-count__reconnecting"></span></span>
          </div>
        </div>
        <ul class="callout callout--edge-primary quiz-options" id="quiz-options" hidden></ul>

        <div id="exam-panel" hidden></div>

        <div class="control__panel" id="quiz-panel">
          <div class="panel status-panel">
            <div class="status-item">
              <span class="status-label">State:</span>
              <span class="status-value" id="state"></span>
            </div>
            <div class="status-item">
              <span class="status-label">Question:</span>
              <span class="status-value" id="question"></span>
            </div>
            <div class="status-item" id="answer-count-panel" hidden>
              <span class="status-label">Answers:</span>
              <span class="status-value" id="answers">0 / 0</span>
            </div>
          </div>

          <div class="actions-panel">
            <div id="lobby-actions">
              <button class="btn btn--success" id="btn-start">Start Game</button>
            </div>
            <div class="actions-row" id="question-actions" hidden>
              <button class="btn btn--danger" id="btn-end">End Question</button>
            </div>
            <div class="actions-row" id="results-actions" hidden>
              <button class="btn btn--primary" id="btn-next">Next Question</button>
              <button class="btn btn--danger" id="btn-end-game">End Game</button>
            </div>
          </div>
        </div>

        <div class="card question-panel" id="question-panel" hidden>
          <h3>Current Question <span class="question__time" id="question-time"></span></h3>
          <div class="question__text" id="question-text"></div>
          <div class="question__options-container" id="question-options"></div>
        </div>

        <div class="panel export-panel" id="export-panel" hidden>
          <h3>Results summary</h3>
          <p class="export-hint" id="export-hint"></p>
          <div class="export-actions">
            <button class="btn btn--primary" id="btn-copy">Copy to clipboard</button>
            <button class="btn btn--secondary" id="btn-download">Download CSV</button>
          </div>
          <div id="export-status" class="export-status"></div>
        </div>

        <div class="panel results-panel" id="results-panel" hidden>
          <h3 id="results-heading">Results</h3>
          <div id="results-content"></div>
        </div>

        <div class="panel leaderboard-panel" id="leaderboard-panel">
          <h3 id="leaderboard-heading">Leaderboard</h3>
          <div id="leaderboard-content"></div>
        </div>

        <div class="panel participants-panel" id="participants-panel" hidden>
          <h3>Participants</h3>
          <p class="participants-hint">
            This quiz records every participant's name and answers, and a name can be used only once.
            Removing a participant frees their name, for somebody who cannot get back in under it;
            what they answered so far stays in the results, marked as removed.
          </p>
          <div id="participants-content"></div>
        </div>
      </div>
    `;

    pageElement("quiz-title").textContent = this.roomState.quizTitle || "Quiz";
    pageElement("room-label").textContent = `Room: ${this.roomState.roomId}`;
    this.updateParticipantCount();
    if (this.isExam) {
      pageElement("quiz-panel").hidden = true;
      const panel = pageElement("exam-panel");
      panel.hidden = false;
      pageElement("leaderboard-heading").textContent = "Scores";
      this.exam = new ExamControl(panel, (message) => {
        // Whatever went wrong before, this is something else.
        pageElement("control-error").hidden = true;
        send(this.ws, message);
      });
    }

    this.updateControlUI();
    this.renderOptions();
    this.renderLeaderboard();
    this.renderParticipants();
    this.renderCurrentQuestion();

    // Event listeners
    pageElement("btn-start").addEventListener("click", () => send(this.ws, { type: "start_game" }));
    pageElement("btn-end").addEventListener("click", () => send(this.ws, { type: "end_question" }));
    // Re-scoring can refresh the results before the next question starts.
    const next = pageElement("btn-next");
    next.addEventListener("click", () => {
      if (this.advancePending || !send(this.ws, { type: "next_question" })) return;
      this.advancePending = true;
      next.disabled = true;
    });
    pageElement("btn-end-game").addEventListener("click", () => this.endGame());
  }

  /**
   * End the quiz -- after asking, if there are questions left.
   *
   * The button sits next to "Next Question", on every results screen, and
   * ending cannot be undone: the room stops taking joins and answers. After
   * the last question there is nothing to lose, and nothing is asked.
   */
  async endGame() {
    const { currentQuestionIndex, totalQuestions } = this.roomState;
    const next = currentQuestionIndex + 2; // 1-based number of the next question
    if (next <= totalQuestions) {
      const unplayed = next === totalQuestions
        ? `Question ${next} has not been played yet.`
        : `Questions ${next} to ${totalQuestions} have not been played yet.`;
      const confirmed = await confirmDialog({
        title: "End the quiz now?",
        text: `${unplayed} Ending the quiz cannot be undone.`,
        confirmLabel: "End quiz",
        cancelLabel: "Continue quiz",
      });
      if (!confirmed) return;
    }
    send(this.ws, { type: "end_game" });
  }

  /**
   * Say which of the quiz's options are in effect, where the presenter sees it
   * before starting: these decide what participants are shown and what is
   * recorded about them, and a typo in the quiz file should not be discovered
   * on the students' phones. Nothing is shown for a quiz that sets none.
   */
  renderOptions() {
    const list = pageElement("quiz-options");
    const { recordResults, leaderboard, showCorrectAnswers } = this.options;
    const lines = [];
    if (this.isExam) {
      list.replaceChildren(...[
        "Student-driven exam: every student works alone, in an order of their own, within the time limit.",
        "Every student's name and answers are recorded for the results file. Names are unique.",
        showCorrectAnswers
          ? "Once everybody has finished, students see their score, their answers and the correct answers."
          : "Once everybody has finished, students see their score, but not the correct answers.",
      ].map((line) => el("li", "quiz-options__item", line)));
      list.hidden = false;
      return;
    }
    if (recordResults === "all") {
      lines.push("Graded: every participant's name and answers are recorded for the results file. Names are unique.");
    } else if (recordResults === "named") {
      lines.push("Participants can agree to have their name and final score in the results file.");
    }
    if (leaderboard === "none") {
      lines.push("Participants do not see the leaderboard, only their own score.");
    } else if (leaderboard === "rank-only") {
      lines.push("Participants do not see the leaderboard, only their own score and rank.");
    }
    if (showCorrectAnswers) {
      lines.push("Participants are shown the correct answer after each question.");
    }
    list.replaceChildren(...lines.map((line) => el("li", "quiz-options__item", line)));
    list.hidden = lines.length === 0;
  }

  /**
   * The participants of a graded quiz, with a way to remove one.
   *
   * Only there, because only there a name stays taken: somebody whose phone
   * died cannot join again under their name until their old entry is removed.
   * That is also why this lists people who are long gone (`left`) -- the
   * leaderboard above drops them once they can no longer reconnect.
   */
  renderParticipants() {
    const panel = pageElement("participants-panel");
    const content = pageElement("participants-content");
    if (!this.graded) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;

    if (this.participants.length === 0) {
      content.replaceChildren(el("p", "empty", "No participants yet"));
      return;
    }

    const ended = this.roomState.state === "ended";
    const sorted = [...this.participants].sort((a, b) => a.name.localeCompare(b.name));
    const list = el("ul", "participants-list");
    for (const participant of sorted) {
      const state = participant.removed ? "removed"
        : participant.left ? "left"
        : participant.connected === false ? "reconnecting"
        : "connected";
      const item = el("li", `participants-list__item participants-list__item--${state}`);
      item.append(el("span", "participants-list__name", participant.name));
      item.append(el("span", "participants-list__state", state));
      item.append(el("span", "participants-list__score", participant.score));
      if (!participant.removed && !ended) {
        const remove = button("btn btn--secondary btn--small participants-list__remove", "Remove");
        // One of many "Remove" buttons: say whom, for a screen reader.
        remove.setAttribute("aria-label", `Remove ${participant.name}`);
        remove.addEventListener("click", () => this.removeParticipant(participant));
        item.append(remove);
      }
      list.append(item);
    }
    content.replaceChildren(list);
  }

  async removeParticipant(participant) {
    const confirmed = await confirmDialog({
      title: `Remove ${participant.name}?`,
      text: "They are disconnected, and the name becomes free for somebody to join under again. " +
        "The answers recorded so far stay in the results file, marked as removed.",
      confirmLabel: "Remove",
      cancelLabel: "Keep",
    });
    if (!confirmed) return;
    send(this.ws, { type: "kick_participant", participantId: participant.id });
    // The server answers with participant_left only if somebody was still
    // there to leave; ask for the list either way.
    this.refreshParticipants();
  }

  updateControlUI() {
    const state = this.roomState.state;
    // Between End Question (or the time limit, or the last answer) and the
    // results; only a question can be closing.
    const closing = state === "question" && this.roomState.closing;

    // Whatever went wrong before, the quiz has moved on.
    pageElement("control-error").hidden = true;

    // The scores of an exam exist once it is over.
    pageElement("leaderboard-panel").hidden = this.isExam && state !== "ended";
    pageElement("lobby-actions").hidden = state !== "lobby";
    pageElement("question-actions").hidden = state !== "question";
    // Says that the click has worked. Without it a lecturer clicks again -- and
    // by then End Game may be in this place.
    pageElement("btn-end").disabled = closing;
    pageElement("results-actions").hidden = state !== "results";
    pageElement("state").textContent = closing ? "closing" : state;
    pageElement("question").textContent =
      `${this.roomState.currentQuestionIndex + 1} / ${this.roomState.totalQuestions}`;
    pageElement("answer-count-panel").hidden = state !== "question";

    // A question's results belong to it: the next question takes them away.
    // After the last one they stay, but can no longer be re-scored.
    if (state === "question") {
      pageElement("results-panel").hidden = true;
      pageElement("results-content").replaceChildren();
    } else if (state !== "results") {
      // In the results only: quiz markup may use the class too.
      // Not in an exam, whose short answers are looked over at the end.
      if (!this.isExam) {
        for (const toggle of pageElement("results-content").querySelectorAll(".answer-group__toggle")) toggle.remove();
      }
    }

    // There is no next question after the last.
    pageElement("btn-next").disabled =
      this.advancePending || this.roomState.currentQuestionIndex + 1 >= this.roomState.totalQuestions;
  }

  /**
   * "38 connected · 2 reconnecting". The first number is who is here now --
   * the people a question waits for; the second is who dropped and may still
   * come back with their score.
   */
  updateParticipantCount() {
    const away = this.roomState.reconnectingCount;
    pageElement("participants").textContent = away > 0
      ? `${this.roomState.participantCount} connected`
      : this.roomState.participantCount;
    pageElement("participants-reconnecting").textContent =
      away > 0 ? ` \u00b7 ${away} reconnecting` : "";
  }

  updateAnswerCount(count, total) {
    pageElement("answers").textContent = `${count} / ${total}`;
  }

  /**
   * Start counting down the open question's time, or stop.
   *
   * @param {number|null} remainingMs what the server says is left, null if
   *   there is no limit or no open question
   */
  setDeadline(remainingMs) {
    clearInterval(this.countdown);
    this.countdown = null;
    this.questionDeadline = remainingMs === null ? null : Date.now() + remainingMs;
    if (this.questionDeadline !== null) {
      this.countdown = setInterval(() => this.renderQuestionTime(), 250);
    }
    this.renderQuestionTime();
  }

  /**
   * Start counting down the time until the room closes.
   *
   * @param {number} closesInMs what the server says is left
   */
  setRoomDeadline(closesInMs) {
    clearInterval(this.roomCountdown);
    this.roomDeadline = Date.now() + closesInMs;
    this.roomCountdown = setInterval(() => this.renderRoomLifetime(), 15_000);
    this.renderRoomLifetime();
  }

  /**
   * "(Lifetime left: 11 h 58 min)" after the room code: when the room closes
   * at the latest, taking the results with it. Rounded down, so it never
   * promises more time than there is.
   */
  renderRoomLifetime() {
    const lifetime = pageElement("room-lifetime");
    const minutes = Math.floor(Math.max(0, this.roomDeadline - Date.now()) / 60_000);
    lifetime.textContent = `(Lifetime left: ${Math.floor(minutes / 60)} h ${minutes % 60} min)`;
    lifetime.title = "The room closes after this time at the latest, even during the quiz. " +
      "Download the results before then.";
  }

  /**
   * "(Time limit: 30 sec – Maximum remaining time: 12 sec)" next to the
   * heading. "Maximum": the question also closes once everybody has answered,
   * or when the presenter ends it.
   */
  renderQuestionTime() {
    // No question in the lobby; a question without a limit has no timeLimit.
    const limit = this.currentQuestion?.timeLimit;
    let text = "";
    if (!(limit > 0)) {
      text = "(No time limit)";
    } else if (this.questionDeadline === null) {
      text = `(Time limit: ${limit} sec)`;
    } else {
      const remaining = Math.ceil(Math.max(0, this.questionDeadline - Date.now()) / 1000);
      text = `(Time limit: ${limit} sec \u2013 Maximum remaining time: ${remaining} sec)`;
      if (remaining === 0) {
        clearInterval(this.countdown);
        this.countdown = null;
      }
    }
    pageElement("question-time").textContent = text;
  }

  renderCurrentQuestion() {
    const panel = pageElement("question-panel");
    const content = pageElement("question-text");
    const optionsEl = pageElement("question-options");

    if (!this.currentQuestion) {
      content.replaceChildren();
      optionsEl.replaceChildren();
      panel.hidden = true;
      return;
    }

    // Question text and options are the deliberate exceptions to building
    // this view with textContent. They are authored by the lecturer and may
    // contain HTML, inline SVG and KaTeX output, so they cannot be escaped.
    // They are scrubbed server-side (see quiz-sanitizer.js) and never contain
    // participant input. fillQuizMarkup() keeps their ids from being taken
    // for this view's own; see quiz-markup.js.
    fillQuizMarkup(content, this.currentQuestion.text);
    this.renderQuestionTime();

    optionsEl.replaceChildren();
    const q = this.currentQuestion;

    if (q.type === "multiple-choice") {
      // The presenter's copy of the question retains correctIndices, so the
      // correct options can be marked here -- this view is never sent to
      // participants.
      const correct = new Set(q.correctIndices);
      const list = el("ol", "question__options");
      q.options.forEach((option, index) => {
        const item = el("li", correct.has(index) ? "question__option question__option--correct" : "question__option");
        const marker = el("span", "question__option-marker", correct.has(index) ? "correct" : "");
        item.append(marker);
        const body = el("span", "question__option-text");
        fillQuizMarkup(body, option);
        item.append(body);
        list.append(item);
      });
      optionsEl.append(list);
    } else if (q.type === "ordering") {
      // The author lists the items in the correct order; participants see
      // them shuffled (see Room.getPublicQuestion()).
      optionsEl.append(el("div", "question__correct-answer", "Correct order:"));
      const list = el("ol", "question__options");
      for (const option of q.options) {
        const item = el("li", "question__option question__option--correct");
        const body = el("span", "question__option-text");
        fillQuizMarkup(body, option);
        item.append(body);
        list.append(item);
      }
      optionsEl.append(list);
    } else if (q.type === "estimation") {
      optionsEl.append(el("div", "question__correct-answer", `Correct answer: ${q.correctAnswer}`));
      if (q.bands) {
        // How the estimates are scored; without bands they are ranked.
        const bands = q.bands.map((band) => `within ${band.within} %: ${band.points}`).join(" · ");
        optionsEl.append(el("div", "question__correct-answer", `Points: ${bands}`));
      }
    } else if (q.type === "short-answer") {
      // As written in the quiz, [optional parts] included: plain text, not
      // markup, so textContent like everything else.
      optionsEl.append(
        el("div", "question__correct-answer", `Accepted: ${q.acceptedAnswers.join(" · ")}`),
      );
    }

    panel.hidden = false;
  }

  /**
   * Format a participant's answer for display.
   *
   * Answers originate from participants, who are untrusted. The server rejects
   * malformed answers (see Room.validateAnswer), but this view does not depend
   * on that: the result is plain text and is inserted via textContent.
   *
   * @param {unknown} answer
   * @param {object} [question] the question answered; an ordering answer is
   *   shown as its items, in the participant's order
   */
  formatAnswer(answer, question) {
    if (Array.isArray(answer) && question?.type === "ordering" && Array.isArray(question.options)) {
      return answer
        .map((index) =>
          Number.isInteger(index) && index >= 0 && index < question.options.length
            ? QuizControl.toPlainText(question.options[index])
            : "?",
        )
        .join(" → ");
    }
    if (Array.isArray(answer)) {
      // Number() matters: with a string index, `index + 1` would concatenate
      // rather than add, carrying the participant's payload through unchanged.
      return answer
        .map((index) => (Number.isInteger(index) ? `Opt ${index + 1}` : "?"))
        .join(", ");
    }
    if (typeof answer === "number" && Number.isFinite(answer)) return String(answer);
    if (typeof answer === "string") return answer; // a short answer
    return "(invalid answer)";
  }

  /**
   * A multiple-choice answer as the options that matter, in the order of the
   * question's numbered list: "Opt 1" in green if chosen and correct, in red
   * and struck through if chosen and wrong, in red if correct but not chosen.
   * Options rather than their text: an option may be a picture. Each mark
   * also says in words what its colour means, for screen readers and as a
   * tooltip. Only option numbers are written, never the participant's data.
   */
  static optionMarks(answer, question) {
    const value = el("span", "answer-value");
    const chosen = new Set(answer);
    const correct = new Set(question.correctIndices);
    question.options.forEach((_, index) => {
      const kind = chosen.has(index)
        ? (correct.has(index) ? "right" : "wrong")
        : (correct.has(index) ? "missed" : null);
      if (!kind) return;
      const meaning = { right: "chosen, correct", wrong: "chosen, wrong", missed: "missed" }[kind];
      const mark = el("span", `answer-option answer-option--${kind}`, `Opt ${index + 1}`);
      mark.title = meaning;
      mark.append(el("span", "visually-hidden", ` (${meaning})`));
      value.append(mark);
    });
    // Nothing chosen, and nothing to choose.
    if (!value.hasChildNodes()) value.textContent = "none";
    return value;
  }

  renderResults(msg) {
    const panel = pageElement("results-panel");
    const content = pageElement("results-content");
    const question = this.currentQuestion;

    const list = el("div", "answers-list");
    for (const a of msg.answers) {
      const item = el("div", "answer-item");
      item.append(el("span", "answer-name", a.name));
      item.append(
        question?.type === "multiple-choice"
          ? QuizControl.optionMarks(a.answer, question)
          : el("span", "answer-value", this.formatAnswer(a.answer, question)),
      );
      const points = a.points;
      item.append(
        el(
          "span",
          `answer-points${points > 0 ? " answer-points--positive" : ""}`,
          `${points} pts`,
        ),
      );
      list.append(item);
    }

    if (this.currentQuestion?.type === "short-answer") {
      content.replaceChildren(this.renderAnswerGroups(msg), list);
    } else {
      content.replaceChildren(list);
    }
    panel.hidden = false;

    this.renderLeaderboard(msg.leaderboard);
  }

  /**
   * The answers to a short-answer question, grouped by spelling as the server
   * compares them, most frequent first: "12× Overloading", "5× Overriding".
   * This is where the common misconceptions show. Participant text, so
   * textContent only.
   *
   * While the results are up, a wrong group can be accepted as right after
   * all, and an acceptance taken back. The list changes only once the server
   * has re-scored and sent the results again, so it never shows a verdict the
   * participants did not get.
   */
  renderAnswerGroups(msg) {
    const { groups } = groupAnswers(
      msg.answers.map((a) => ({
        answer: a.answer,
        correct: a.points > 0,
        acceptedByPresenter: a.acceptedByPresenter === true,
      })),
      { match: msg.match, ignoreSpacesAround: msg.ignoreSpacesAround },
    );
    return this.answerGroupList(msg.questionIndex, groups);
  }

  /** Groups of short answers as a list, with a way to accept a wrong one. */
  answerGroupList(questionIndex, groups) {
    const list = el("ol", "answer-groups");
    for (const group of groups) {
      const item = el("li", group.isCorrect ? "answer-group answer-group--correct" : "answer-group");
      item.append(el("span", "answer-group__count", `${group.count}×`));
      item.append(el("span", "answer-group__text", group.text));
      if (group.acceptedByPresenter) {
        item.append(el("span", "answer-group__note", "accepted by you"));
        item.append(this.acceptButton(questionIndex, group.text, false));
      } else if (!group.isCorrect) {
        item.append(this.acceptButton(questionIndex, group.text, true));
      }
      list.append(item);
    }
    return list;
  }

  /**
   * Accept a group of short answers as right, or take that back. The spelling
   * stands for its whole group: the server re-scores every answer in the same
   * normalized form. Removed once the quiz moves on; see updateControlUI().
   */
  acceptButton(questionIndex, answer, accepted) {
    const toggle = button("btn btn--secondary btn--small answer-group__toggle", accepted ? "Accept" : "Undo");
    toggle.title = accepted
      ? "Count this answer as correct for everybody who gave it"
      : "Count this answer as wrong again";
    // One per group, so the label says which; an attribute, never markup.
    toggle.setAttribute("aria-label", accepted ? `Accept "${answer}"` : `Undo accepting "${answer}"`);
    toggle.addEventListener("click", () => {
      toggle.disabled = true;
      send(this.ws, { type: "accept_answer", questionIndex, answer, accepted });
    });
    return toggle;
  }

  /**
   * After an exam, the answers to every short-answer question, as in the results
   * of a live question: here, too, a wrong one can be accepted after all. The
   * server then scores everybody again and sends the results anew -- to the
   * students as well.
   */
  renderShortAnswers() {
    if (!this.isExam) return;
    const questions = this.statistics.questions.filter((q) => q.type === "short-answer" && q.answers.length > 0);
    const blocks = questions.map((q) => {
      const block = el("div", "short-answers");
      const heading = el("h4", "short-answers__heading", `Question ${q.questionIndex + 1}`);
      block.append(
        heading,
        el("p", "short-answers__question", QuizControl.toPlainText(q.text)),
        el("p", "short-answers__accepted", `Accepted: ${q.acceptedAnswers.join(" · ")}`),
        this.answerGroupList(q.questionIndex, q.answers),
      );
      return block;
    });
    const hint = el("p", "participants-hint",
      "Look over the answers that count as wrong. If you accept one, everybody who gave it gets the points, " +
      "and the results file and the students' results are updated.");
    pageElement("results-content").replaceChildren(hint, ...blocks);
    pageElement("results-heading").textContent = "Short answers";
    pageElement("results-panel").hidden = blocks.length === 0;
  }

  renderLeaderboard(leaderboard = this.roomState.leaderboard) {
    const content = pageElement("leaderboard-content");

    // Without those who have just been removed: the server leaves them off the
    // next leaderboard, and until then this one would still show them.
    const list = leaderboard.filter((entry) => !this.goneIds.has(entry.id));
    if (list.length === 0) {
      // The leaderboard fills once a question has been scored; until then,
      // those who joined are counted at the top.
      const text = this.roomState.participantCount > 0 ? "No scores yet" : "No participants yet";
      content.replaceChildren(el("p", "empty", text));
      return;
    }

    const board = el("div", "leaderboard");
    list.forEach((entry, i) => {
      const away = this.reconnectingIds.has(entry.id);
      const item = el("div", away ? "leaderboard__item leaderboard__item--away" : "leaderboard__item");
      item.append(el("span", "leaderboard__rank", i + 1));
      const name = el("span", "leaderboard__name", entry.name);
      if (away) name.append(el("span", "leaderboard__away", "reconnecting"));
      item.append(name);
      item.append(el("span", "leaderboard__score", entry.score));
      board.append(item);
    });

    content.replaceChildren(board);
  }

  /**
   * Show the export controls once the quiz has finished.
   *
   * The statistics arrive with `game_ended`, so they are already in hand when
   * the lecturer needs them -- reopening the control view later re-requests
   * them, but only for as long as the room lives on the server.
   */
  renderExportPanel() {
    const panel = pageElement("export-panel");
    const hint = pageElement("export-hint");
    // Each null unless the quiz records names: by consent, or all of them.
    const { questions, totalQuestions, namedResults, individualResults, droppedIndividualResults: dropped } =
      this.statistics;
    hint.textContent =
      (this.isExam ? "The exam is over. " : `${questions.length} of ${totalQuestions} question(s) played. `) +
      "The summary shows how each question was answered, so you can see which " +
      "topics need revisiting. " +
      (individualResults !== null
        ? `It also lists every participant by name (${individualResults.length} row(s)), with every answer they gave ` +
          "and the points it scored, for grading. Download it now: the server stores nothing " +
          "permanently and discards these results shortly after this window is closed." +
          (dropped > 0
            ? ` Warning: the records of ${dropped} participant(s) who had left were dropped, ` +
              "because the room held more records than it keeps."
            : "")
        : namedResults === null
          ? "It contains no participant names."
          : `It also lists the names and final scores of the ${namedResults.length} participant(s) ` +
            "who agreed to this; everyone else is left out, and no individual answers are included.");

    panel.hidden = false;

    const status = pageElement("export-status");
    const btnCopy = pageElement("btn-copy");
    const btnDownload = pageElement("btn-download");

    btnCopy.onclick = async () => {
      const csv = this.buildCsv();
      if (await copyText(csv)) {
        status.textContent = "Copied to clipboard.";
        return;
      }
      // A selectable textarea rather than losing the data.
      status.textContent = "Clipboard unavailable - select and copy manually:";
      const area = el("textarea", "export-fallback");
      area.value = csv;
      area.rows = 12;
      area.readOnly = true;
      status.after(area);
      area.select();
    };

    btnDownload.onclick = () => {
      const fileName = `quiz-results-${this.statistics.roomId}.csv`;
      // The byte order mark tells spreadsheets the file is UTF-8.
      download(fileName, `\ufeff${this.buildCsv()}`, "text/csv;charset=utf-8");
      status.textContent = `Downloaded ${fileName}`;
    };
  }

  /**
   * Reduce lecturer-authored HTML to readable plain text for the CSV.
   * Uses a detached element, so nothing is parsed into the live document.
   *
   * The text of a rendered formula is its MathML, its TeX source and its
   * layout all at once ("O(nlog⁡n)O(n \log n)O(nlogn)"), so a formula becomes
   * its TeX source alone. The text of a picture is the labels drawn in it
   * ("13681014" for a tree), so a picture becomes its description.
   *
   * A formula is found by its TeX source, not by the class "katex" alone:
   * quiz markup may use that class too, and its text stays as it is.
   */
  static toPlainText(html) {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    for (const tex of holder.querySelectorAll('.katex annotation[encoding="application/x-tex"]')) {
      tex.closest(".katex").replaceWith(`$${tex.textContent}$`);
    }
    for (const picture of holder.querySelectorAll("svg, img")) {
      const label = picture.getAttribute("aria-label") || picture.getAttribute("alt");
      picture.replaceWith(label ? ` [picture: ${label}] ` : " [picture] ");
    }
    return holder.textContent.replace(/\s+/g, " ").trim();
  }

  /**
   * When the quiz was played, in the lecturer's own time zone: YYYY-MM-DD and
   * HH:MM, which a spreadsheet reads as a date and a time whatever its locale.
   */
  static localDateAndTime(epochMs) {
    const d = new Date(epochMs);
    const two = (n) => String(n).padStart(2, "0");
    return [
      `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
      `${two(d.getHours())}:${two(d.getMinutes())}`,
    ];
  }

  /** Quote a CSV field per RFC 4180. */
  static csvField(value) {
    if (value === null || value === undefined) return "";
    const text = String(value);
    return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  static csvRow(fields) {
    return fields.map(QuizControl.csvField).join(",");
  }

  /**
   * Text a participant typed, as a cell of its own. A spreadsheet reads a
   * cell that starts with = + - or @ as a formula, so such a cell gets the
   * apostrophe that tells it not to; the answer is what follows it.
   */
  static csvText(value) {
    const text = String(value);
    return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  }

  /**
   * One participant's answer to one question, for a cell of the individual
   * results. Options and items by the numbers the summary above gives them:
   * "1 | 3" is the first and third option, "2 > 1 > 3" the order the items
   * were put in (the correct one is 1 > 2 > 3). Empty when not answered.
   *
   * @param {string} type The question's type.
   * @param {unknown} answer As the server recorded it; see
   *   Room.getIndividualResults().
   */
  static recordedAnswer(type, answer) {
    if (type === "multiple-choice") {
      return answer.length === 0 ? "(nothing selected)" : answer.map((i) => i + 1).join(" | ");
    }
    if (type === "ordering") return answer.map((i) => i + 1).join(" > ");
    if (type === "estimation") return answer;
    return QuizControl.csvText(answer);
  }

  /**
   * Build the results summary.
   *
   * One row per answer option for multiple-choice questions, one per distinct
   * answer to a short-answer question, one per item of an ordering question,
   * and one per estimation question, so
   * the whole thing opens as a flat table in a
   * spreadsheet and sorts by "percent correct" to surface the weak topics.
   */
  buildCsv() {
    const stats = this.statistics;
    const rows = [];

    rows.push(QuizControl.csvRow(["Quiz", stats.quizTitle]));
    rows.push(QuizControl.csvRow(["Room", stats.roomId]));
    // The name the session was started under -- typically the course.
    rows.push(QuizControl.csvRow(["Session", QuizControl.csvText(stats.sessionName)]));
    const [date, time] = QuizControl.localDateAndTime(stats.playedAt);
    rows.push(QuizControl.csvRow(["Date", date]));
    rows.push(QuizControl.csvRow(["Time", time]));
    if (stats.mode === "exam") {
      rows.push(QuizControl.csvRow(["Mode", "Student-driven exam"]));
      rows.push(QuizControl.csvRow(["Minutes", stats.examMinutes]));
      rows.push(QuizControl.csvRow(["Questions", stats.totalQuestions]));
    } else {
      rows.push(QuizControl.csvRow(["Questions played", `${stats.questions.length} of ${stats.totalQuestions}`]));
    }
    rows.push("");

    rows.push(
      QuizControl.csvRow([
        "Question #", "Type", "Question", "Responses", "Option", "Correct option?",
        "Times chosen", "Share of responses", "Fully correct", "Percent correct",
      ]),
    );

    for (const q of stats.questions) {
      const number = q.questionIndex + 1;
      const text = QuizControl.toPlainText(q.text);
      const share = (n) => (q.responseCount ? `${((n / q.responseCount) * 100).toFixed(1)}%` : "");
      const percentCorrect = share(q.correctCount);

      if (q.type === "multiple-choice") {
        q.options.forEach((option, i) => {
          rows.push(
            QuizControl.csvRow([
              number,
              "multiple-choice",
              i === 0 ? text : "",
              i === 0 ? q.responseCount : "",
              `${i + 1}. ${QuizControl.toPlainText(option.text)}`,
              option.isCorrect ? "yes" : "no",
              option.count,
              share(option.count),
              i === 0 ? q.correctCount : "",
              i === 0 ? percentCorrect : "",
            ]),
          );
        });
      } else if (q.type === "short-answer") {
        rows.push(
          QuizControl.csvRow([
            number, "short-answer", text, q.responseCount,
            `accepted: ${q.acceptedAnswers.join(" | ")}`, "", "", "",
            q.correctCount, percentCorrect,
          ]),
        );
        // One row per distinct answer, numbered like the options of a
        // multiple-choice question. The number in front is also what keeps a
        // participant's "=HYPERLINK(...)" from being read as a formula. The
        // answers accepted in class are marked: they belong in the quiz's
        // acceptedAnswers next time.
        q.answers.forEach((answer, i) => {
          rows.push(
            QuizControl.csvRow([
              "", "", "", "",
              `${i + 1}. ${answer.text}`,
              answer.acceptedByPresenter ? "yes (accepted by presenter)" : answer.isCorrect ? "yes" : "no",
              answer.count,
              share(answer.count),
              "", "",
            ]),
          );
        });
        if (q.otherAnswerCount) {
          rows.push(
            QuizControl.csvRow([
              "", "", "", "", "(other answers)", "", q.otherAnswerCount, share(q.otherAnswerCount), "", "",
            ]),
          );
        }
      } else if (q.type === "ordering") {
        // One row per item, in the correct order, with how many answers put
        // it in its place ("Times chosen"): the item misplaced most is the
        // misconception.
        q.items.forEach((item, i) => {
          rows.push(
            QuizControl.csvRow([
              number,
              "ordering",
              i === 0 ? text : "",
              i === 0 ? q.responseCount : "",
              `${i + 1}. ${QuizControl.toPlainText(item.text)}`,
              `position ${i + 1}`,
              item.placedCorrectly,
              share(item.placedCorrectly),
              i === 0 ? q.correctCount : "",
              i === 0 ? percentCorrect : "",
            ]),
          );
        });
      } else if (q.type === "estimation") {
        // A rough "how many knew it", unless the author said what close is:
        // then the bands below count that, and 10 % would be a third measure.
        const within = q.bands || q.withinTenPercent === null ? null : q.withinTenPercent;
        rows.push(
          QuizControl.csvRow([
            number, "estimation", text, q.responseCount,
            `correct: ${q.correctAnswer}`, "", "", "",
            within === null ? "" : `${within} within 10%`,
            within === null ? "" : share(within),
          ]),
        );
        rows.push(
          QuizControl.csvRow([
            "", "", "", "",
            `min ${q.min} / median ${q.median} / mean ${q.mean === null ? "" : q.mean.toFixed(2)} / max ${q.max}`,
            "", "", "", "", "",
          ]),
        );
        // With bands of the author's own: how many estimates each one scored.
        for (const band of q.bands ?? []) {
          rows.push(
            QuizControl.csvRow([
              "", "", "", "",
              `within ${band.within} %: ${band.points} points`, "", band.count, share(band.count), "", "",
            ]),
          );
        }
      }
    }

    // Only in a quiz that asked for consent, and only the participants who
    // gave it: name and final score, nothing per question. The server sends
    // this list only once the game has ended. Names cannot start a formula --
    // the server accepts only letters, spaces, hyphens and apostrophes, and
    // the first character must be a letter (name-validator.js).
    if (stats.namedResults !== null) {
      rows.push("");
      rows.push(QuizControl.csvRow(["Final results (participants who agreed to be named)"]));
      if (stats.namedResults.length === 0) {
        rows.push(QuizControl.csvRow(["No participant agreed to be named."]));
      } else {
        rows.push(QuizControl.csvRow(["Name", "Final score"]));
        for (const entry of stats.namedResults) {
          rows.push(QuizControl.csvRow([entry.name, entry.score]));
        }
      }
    }

    // Only in a quiz that records all answers (recordResults: "all"), and only
    // once it has ended: everybody by name, with each answer and its points.
    // One row per participant, two columns per played question.
    if (stats.individualResults !== null) {
      rows.push("");
      rows.push(QuizControl.csvRow(["Individual results (every participant, recorded for grading)"]));
      const dropped = stats.droppedIndividualResults;
      if (dropped > 0) {
        rows.push(QuizControl.csvRow([
          `Warning: the records of ${dropped} participant(s) who had left were dropped.`,
        ]));
      }
      if (stats.individualResults.length === 0) {
        rows.push(QuizControl.csvRow(["Nobody took part."]));
      } else {
        const header = ["Name", "Status", "Final score"];
        for (const q of stats.questions) {
          header.push(`Q${q.questionIndex + 1} answer`, `Q${q.questionIndex + 1} points`);
        }
        rows.push(QuizControl.csvRow(header));
        for (const entry of stats.individualResults) {
          const answers = new Map(entry.answers.map((a) => [a.questionIndex, a]));
          const row = [entry.name, entry.removed ? "removed by lecturer" : "", entry.score];
          for (const q of stats.questions) {
            const given = answers.get(q.questionIndex);
            row.push(given ? QuizControl.recordedAnswer(q.type, given.answer) : "", given ? given.points : 0);
          }
          rows.push(QuizControl.csvRow(row));
        }
      }
    }

    return rows.join("\r\n");
  }

  /**
   * Say what went wrong, above the view: a refused connection before there is
   * one, a refused action while it is up. The view stays; the next step of
   * the quiz takes the message away (see updateControlUI()).
   */
  showError(message) {
    const banner = pageElement("control-error");
    banner.textContent = message;
    banner.hidden = false;
  }
}

// A module runs once the page has been parsed.
new QuizControl().init();
