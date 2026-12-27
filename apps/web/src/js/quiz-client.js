import { PROTOCOL_VERSION, PROTOCOL_MISMATCH } from '@lecturedoc2/quizzy/protocol';
import { createI18n, detectLocale, escapeHtml, translatePage } from './i18n.js';
import { send, socketUrl } from './dom.js';
import { steadyNow } from './steady-clock.js';
import { checkName } from '@quizzy/core/name-rules.js';
import { answerFields } from './answer-fields.js';
import { dismissDialog } from './confirm-dialog.js';
import { ExamPage } from './exam-page.js';
import { pageElement, quizMarkupSlots } from './quiz-markup.js';

/** This page's language: ?lang= if given, else the browser's; see i18n.js. */
const i18n = createI18n(detectLocale(window.location.search, navigator.languages));
const { t, html } = i18n;

/**
 * Close code the server uses when another connection has taken over this
 * participant with the same resume token (a duplicated tab, say). Final: two
 * tabs that both reconnected on it would take the identity from each other
 * forever. Mirrors SUPERSEDED_CLOSE_CODE in src/server.js.
 */
const SUPERSEDED_CLOSE_CODE = 4000;

/**
 * Reconnect backoff: 1 s, 2 s, 4 s, ... capped at 30 s, each with +-50 %
 * jitter. The jitter is not decoration. A hall-wide wifi blip drops every phone
 * at the same instant, and without it they would all come back at the same
 * instant too -- from one egress address, while the server still counts their
 * old, half-open sockets against that address.
 */
const RECONNECT_INITIAL_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

/**
 * Where the resume token is kept across a reload. sessionStorage, not
 * localStorage or a cookie: it is per tab, never leaves the page unless this
 * code sends it, and is gone when the tab closes -- which is what keeps it
 * within "strictly necessary for the service the user asked for" (see
 * PARTICIPANT-REATTACH.md). Keyed by room, written only once the student has
 * pressed Join, and removed when the quiz ends or the token is refused.
 */
const STORAGE_PREFIX = 'quizzy:resume:';

/** States after which the page never reconnects. */
const FINAL_STATES = new Set(['ended', 'left', 'kicked', 'superseded', 'fatal']);

/** Asking to be let into a running exam failed, but the form may be tried again. */
const ADMISSION_RETRY_CODES = new Set(['name_taken', 'exam_admissions_full']);

/** Where a practice game sends the student to pick another quiz. */
const PRACTICE_LIST_URL = 'practice.html';

/**
 * Whether two answers are the same: an answer on screen and one already sent.
 * Answers are numbers, strings and arrays of numbers -- in the same form on
 * both sides, see renderQuestion() -- so their JSON is a fair comparison.
 */
function sameAnswer(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The items of an ordering question in `order` (positions in `options`), as
 * a numbered list for the feedback. `modifier` is a further class. The items'
 * markup goes into slots of `markup` (see quiz-markup.js).
 */
function orderingListHtml(order, options, markup, modifier = '') {
  return `
    <ol class="ordering ordering--feedback ${modifier}" role="list">
      ${order.map((i) => `
        <li class="ordering__item">
          <span class="ordering__number" aria-hidden="true"></span>
          <div class="ordering__content" ${markup.slot(options[i])}></div>
        </li>
      `).join('')}
    </ol>
  `;
}

class QuizClient {
  constructor() {
    this.ws = null;
    this.roomId = null;
    this.participantId = null;
    this.quizTitle = null;
    // join, joined, question, results, ended, kicked, superseded, fatal; in an
    // exam: join, applicant, joined, exam, exam-waiting, ended, left, ...
    this.state = 'join';
    // The credential that lets this participant come back after a drop. Held
    // in memory for the life of the page, which already survives the common
    // case -- the socket dies, the page does not -- and mirrored to
    // sessionStorage for a reload.
    this.resumeToken = null;
    this.reconnecting = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    // Index of the last question this page showed, or null before the page
    // has seen the room (a fresh load). Together with answerSubmitted, it is
    // how a rejoin works out what happened while the page was away.
    this.questionIndex = null;
    this.answerSubmitted = false;
    // The question on screen (see renderQuestion()), and the answer last sent
    // for it: { answer, confirmed, replaced }, or null before Submit.
    this.questionView = null;
    this.submission = null;
    // When its time is up, or null without a limit; see setQuestionDeadline().
    this.questionDeadline = null;
    this.rejoinContext = null;
    // A practice game: one student, no presenter, the server moves it on.
    // practiceQuizId comes from `?practice=` and names the catalog entry.
    this.practice = false;
    this.practiceQuizId = null;
    // Consent to having one's name and final score in the lecturer's export,
    // as the server last confirmed it; null when the quiz does not ask.
    // Never stored on the device: a rejoin gets it back from the server.
    this.recordsNamedResults = false;
    this.consent = null;
    this.consentPending = false;
    // A graded quiz: name and every answer are recorded, and nobody is asked.
    // Said on the join form before joining, and from then on above the quiz.
    this.recordsAllResults = false;
    // Where every view of the page is rendered.
    this.content = pageElement('content');
    // A student-driven exam: its screens, and whether this is one. The name is
    // kept while the lecturer has yet to let the student in, to ask again after
    // a dropped connection.
    this.isExam = false;
    this.applicantName = null;
    this.exam = new ExamPage({
      content: this.content,
      i18n,
      send: (message) => send(this.ws, message),
      showNotice: (message) => this.showNotice(message),
      renderFeedback: (feedback, markup) => this.renderFeedback(feedback, markup)
    });
  }

  init() {
    translatePage(i18n);
    const urlParams = new URLSearchParams(window.location.search);
    this.roomId = urlParams.get('room');
    this.practiceQuizId = urlParams.get('practice');

    if (this.practiceQuizId) {
      this.enterPracticeMode();
    } else if (!this.roomId) {
      this.showError(t('join.noRoom'));
      return;
    } else {
      pageElement('room-id').textContent = this.roomId;
    }

    // A reload, a restored tab or a re-opened link in the same tab: try to
    // carry on as the participant this tab already was. A practice game that
    // has not started yet has no room, and so nothing to carry on with.
    this.resumeToken = this.roomId ? this.loadResumeToken() : null;
    this.renderWaiting(
      t(this.resumeToken ? 'status.reconnecting'
        : this.practiceQuizId ? 'status.startingPractice'
          : 'status.checking')
    );
    // One socket for the whole visit: the room's state is fetched over it
    // before the name is asked for, and the join then reuses it.
    this.connect();
  }

  /**
   * Set the page heading and the browser tab title together.
   *
   * The heading is outside #content, so none of the render* methods touch it;
   * it therefore has to be updated explicitly at each state change. Missing
   * that is what left "Join Quiz" above a question the student was answering.
   */
  setHeading(text) {
    pageElement('page-title').textContent = text;
    document.title = text;
  }

  /**
   * "Question 3 of 10" in the footer, or nothing. Like the heading it is
   * outside #content, so it stays through the results until the next question.
   */
  showProgress(text) {
    const progress = pageElement('question-progress');
    progress.textContent = text || '';
    progress.hidden = !text;
  }

  /**
   * Switch the page to a practice game. There is no room code to show --
   * nobody else can join -- and nothing on the page is about other players.
   */
  enterPracticeMode() {
    this.practice = true;
    document.querySelector('.room-code').hidden = true;
    if (this.state === 'join') this.setHeading(t('practice.heading'));
  }

  /** A spinner and what the page is waiting for. */
  renderWaiting(message) {
    this.content.innerHTML = `
      <div class="waiting">
        <div class="spinner"></div>
        <p></p>
      </div>
    `;
    this.content.querySelector('p').textContent = message;
  }

  connect() {
    const ws = new WebSocket(socketUrl());
    this.ws = ws;

    ws.onopen = () => {
      if (this.resumeToken) {
        send(ws, {
          type: 'rejoin_room',
          protocolVersion: PROTOCOL_VERSION,
          roomId: this.roomId,
          resumeToken: this.resumeToken
        });
      } else if (this.practiceQuizId) {
        send(ws, {
          type: 'start_practice',
          protocolVersion: PROTOCOL_VERSION,
          quizId: this.practiceQuizId
        });
      } else if (this.state === 'applicant') {
        this.join(this.applicantName);
      } else {
        this.requestRoomStatus(ws);
      }
    };

    // Events from a socket this page has already given up on are ignored, so
    // a late close from the old connection cannot tear down the new one.
    ws.onmessage = (event) => {
      if (ws !== this.ws) return;
      this.handleMessage(JSON.parse(event.data));
    };

    ws.onclose = (event) => {
      if (ws !== this.ws) return;
      this.handleClose(event);
    };

    // `error` is always followed by `close`, and the close handler decides what
    // happens next. Rendering an error here would wipe the very screen a
    // reconnect is about to restore.
    ws.onerror = () => {};
  }

  /**
   * The socket is gone. Reconnect if this page holds a participant's resume
   * token; otherwise there is nobody to come back as.
   */
  handleClose(event) {
    if (FINAL_STATES.has(this.state)) return;

    if (event.code === SUPERSEDED_CLOSE_CODE) {
      this.state = 'superseded';
      // The identity has moved to the other connection. Forgetting it here
      // means reloading this tab offers a fresh join instead of taking the
      // identity back.
      this.exam.stop();
      this.clearResumeToken();
      this.updateConsent(false, null);
      this.setReconnecting(false);
      this.showError(t('connection.superseded'));
      return;
    }

    if (!this.resumeToken && this.state !== 'applicant') {
      this.setReconnecting(false);
      this.showError(t('connection.lost'));
      return;
    }

    this.scheduleReconnect();
  }

  scheduleReconnect() {
    this.setReconnecting(true);
    clearTimeout(this.reconnectTimer);
    const base = Math.min(RECONNECT_MAX_MS, RECONNECT_INITIAL_MS * 2 ** this.reconnectAttempt);
    const delay = base * (0.5 + Math.random());
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  /**
   * Show or hide the "reconnecting" state. The last screen stays visible but
   * dimmed and inert underneath: re-rendering it would invite an answer that
   * cannot be sent, and blanking it would lose the student's place.
   */
  setReconnecting(on) {
    this.reconnecting = on;
    const banner = pageElement('connection-banner');
    banner.hidden = !on;
    // In an exam the clock keeps running, so the student keeps working: the
    // question on screen is theirs alone, and is saved once the connection is
    // back. See ExamPage.question().
    const working = this.state === 'exam' && this.exam.working;
    banner.textContent = t(working ? 'exam.connectionBanner' : 'connection.banner');
    this.content.classList.toggle('content--stale', on && !working);
    if (!working) {
      this.content.inert = on;
      if (on) dismissDialog();
    }
    // A consent change cannot be sent while the socket is down.
    this.renderConsentStatus();
  }

  /**
   * Record what the server says about consent and show it.
   *
   * A practice game says none of this: it records nothing.
   *
   * @param {boolean} [recordsNamedResults] Whether this quiz asks at all.
   * @param {boolean|null} [consent] The participant's choice, as recorded.
   * @param {string} [recordResults] The quiz's `recordResults`; 'all' is a
   *   graded quiz, which records without asking.
   */
  updateConsent(recordsNamedResults = false, consent = null, recordResults = 'none') {
    this.recordsAllResults = recordResults === 'all';
    this.recordsNamedResults = recordsNamedResults;
    this.consent = recordsNamedResults ? consent : null;
    this.consentPending = false;
    this.renderConsentStatus();
  }

  /**
   * Show the participant what they chose about being named in the lecturer's
   * export, and -- until the quiz ends -- let them change it. Withdrawing has
   * to be as easy as agreeing.
   *
   * Only ever shows what the server confirmed: a click sends `set_consent`
   * and the text changes on `consent_updated`, not before.
   */
  renderConsentStatus() {
    const box = pageElement('consent-status');
    box.classList.toggle('callout--edge-danger', this.recordsAllResults);
    // While somebody works on their exam, the question gets the room.
    if (this.state === 'exam') {
      box.hidden = true;
      return;
    }
    if (this.recordsAllResults) {
      // Nothing to choose, so no button: the line only keeps saying what the
      // join form said.
      const text = document.createElement('span');
      text.className = 'consent-status__text';
      const over = this.state === 'ended';
      text.textContent = this.isExam
        ? t(over ? 'exam.wasRecorded' : 'exam.isRecorded')
        : t(over ? 'graded.wasRecorded' : 'graded.isRecorded');
      box.replaceChildren(text);
      box.classList.remove('consent-status--given');
      box.hidden = false;
      return;
    }
    if (!this.recordsNamedResults || this.consent === null) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }

    const final = this.state === 'ended';
    const text = document.createElement('span');
    text.className = 'consent-status__text';
    if (final) {
      text.textContent = t(this.consent ? 'consent.wereIncluded' : 'consent.wasNotRecorded');
    } else {
      text.textContent = t(this.consent ? 'consent.willBeIncluded' : 'consent.willNotBeRecorded');
    }
    box.replaceChildren(text);
    box.classList.toggle('consent-status--given', this.consent);

    if (!final) {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'consent-toggle';
      button.className = 'btn btn--secondary consent-status__toggle';
      button.textContent = t(this.consent ? 'consent.withdraw' : 'consent.give');
      button.disabled = this.consentPending || this.reconnecting;
      button.addEventListener('click', () => this.requestConsent(!this.consent));
      box.append(button);
    }
    box.hidden = false;
  }

  requestConsent(consent) {
    if (!send(this.ws, { type: 'set_consent', consent })) return;
    this.consentPending = true;
    this.renderConsentStatus();
  }

  /** A short message above the content that outlives the next render. */
  showNotice(message) {
    const notice = pageElement('notice');
    notice.textContent = message || '';
    notice.hidden = !message;
  }

  storageKey() {
    return STORAGE_PREFIX + this.roomId;
  }

  // Every storage access is guarded: sessionStorage can be missing or throw
  // (blocked site data, some private modes), and the page must then simply
  // work without surviving a reload.
  loadResumeToken() {
    try {
      const token = window.sessionStorage.getItem(this.storageKey());
      return typeof token === 'string' && token.length > 0 && token.length <= 128 ? token : null;
    } catch {
      return null;
    }
  }

  saveResumeToken() {
    if (!this.resumeToken) return;
    try {
      window.sessionStorage.setItem(this.storageKey(), this.resumeToken);
    } catch { /* no storage: reconnecting still works, reloading does not */ }
  }

  clearResumeToken() {
    this.resumeToken = null;
    try {
      window.sessionStorage.removeItem(this.storageKey());
    } catch { /* nothing to remove */ }
  }

  /**
   * Render the join form, adapted to what the room is currently doing.
   *
   * The page used to offer a bare "Join Quiz" whatever the state, so a student
   * arriving late had no idea the quiz was already running -- nor how much of
   * it they had missed.
   *
   * @param {object} status The room_status payload.
   */
  renderJoinForm(status) {
    this.state = 'join';
    this.showProgress(null);
    if (status.quizTitle) this.quizTitle = status.quizTitle;
    const inProgress = status.state !== 'lobby';
    // An open question can still be answered; once its results are up, it is
    // missed too.
    const missed = !inProgress ? 0
      : status.state === 'question' ? status.currentQuestionIndex
        : status.currentQuestionIndex + 1;
    // Only when the quiz's author opted in. Never pre-ticked: consent is
    // something the student gives, not something they have to undo.
    const offerConsent = status.recordsNamedResults;
    // A graded quiz records name and answers without asking. There is nothing
    // to tick; what there is to do is say so before anybody joins.
    const graded = status.recordResults === 'all';
    // A student-driven exam says so, and how long it takes. Once it is running,
    // the lecturer has to let people in.
    const { exam } = status;
    this.isExam = exam !== undefined;

    this.content.innerHTML = `
      <div id="room-state" class="room-state"></div>
      <form id="join-form">
        ${graded ? `<p class="callout callout--edge-danger graded-notice" id="graded-notice" role="note">${html(exam ? 'exam.joinNotice' : 'graded.joinNotice')}</p>` : ''}
        <input type="text" id="name" class="input" placeholder="${html(graded ? 'join.namePlaceholderGraded' : 'join.namePlaceholder')}"
          autocomplete="off" autocapitalize="words" autocorrect="off" spellcheck="false" required>
        ${offerConsent ? `
        <label class="consent-option" for="consent">
          <input type="checkbox" id="consent" class="consent-option__box">
          <span>${html('consent.label')}</span>
        </label>` : ''}
        <button type="submit" class="btn btn--primary btn--full" id="join-btn"></button>
        <div id="name-error" class="error" hidden></div>
      </form>
      <p class="join-privacy" id="join-privacy">
        ${html(exam ? 'privacy.joinExam' : 'privacy.join')}${offerConsent ? ` ${html('privacy.joinConsent')}` : ''}${graded ? ` ${html('privacy.joinGraded')}` : ''}
      </p>
    `;

    // Built with textContent: the quiz title is written by the lecturer and is
    // not put through the HTML sanitizer, so it must not be parsed as markup.
    const stateEl = pageElement('room-state');
    if (status.quizTitle) {
      const title = document.createElement('div');
      title.className = 'room-state__title';
      title.textContent = status.quizTitle;
      stateEl.append(title);
    }

    this.setHeading(exam
      ? t(inProgress ? 'exam.headingRunning' : 'exam.heading')
      : t(inProgress ? 'join.headingInProgress' : 'join.heading'));

    const detail = document.createElement('div');
    detail.className = inProgress
      ? 'room-state__detail room-state__detail--live callout callout--info'
      : 'room-state__detail';
    if (exam) {
      detail.textContent = inProgress
        ? t('exam.joinRunning')
        : t('exam.joinLobby', { count: exam.minutes });
    } else if (inProgress) {
      const progress = {
        current: Math.min(status.currentQuestionIndex + 1, status.totalQuestions),
        total: status.totalQuestions,
        count: missed
      };
      detail.textContent = t(missed > 0 ? 'join.progressMissed' : 'join.progress', progress);
    } else {
      detail.textContent = t('join.waitingForStart');
    }
    stateEl.append(detail);

    pageElement('join-btn').textContent = exam
      ? t(inProgress ? 'exam.buttonRunning' : 'exam.button')
      : t(inProgress ? 'join.buttonInProgress' : 'join.button');

    // An error is about the name as it was sent: once it is being changed,
    // the error no longer holds.
    pageElement('name').addEventListener('input', () => {
      pageElement('name-error').hidden = true;
    });

    pageElement('join-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const nameInput = pageElement('name');
      const name = nameInput.value.trim();
      const errorEl = pageElement('name-error');

      // The server's own rules (see name-rules.js), so the two cannot
      // disagree; a refusal has the same `code`, and so the same translation.
      const validation = checkName(name);
      if (!validation.valid) {
        errorEl.textContent = t(`error.${validation.code}`, validation.params);
        errorEl.hidden = false;
        return;
      }

      errorEl.hidden = true;
      const consentBox = pageElement('consent');
      this.applicantName = validation.name;
      this.join(validation.name, !!(consentBox && consentBox.checked));
    });
  }

  /** Ask what the room is doing, for the join form (see room_status). */
  requestRoomStatus(ws) {
    send(ws, { type: 'room_status', protocolVersion: PROTOCOL_VERSION, roomId: this.roomId });
  }

  join(name, consent = false) {
    const sent = send(this.ws, {
      type: 'join_room',
      protocolVersion: PROTOCOL_VERSION,
      roomId: this.roomId,
      name: name,
      consent: consent
    });
    if (!sent) this.showError(t('connection.lost'));
  }

  /**
   * After a rejoin, say which questions closed while this page was away and
   * scored nothing for this participant -- rather than silently jumping ahead.
   *
   * Only meaningful when the page has seen the room before the drop; after a
   * reload there is no "before" to compare with, and nothing is said.
   *
   * @param {number} currentIndex The question the room is on now.
   * @param {boolean} currentOpen Whether that question is still taking answers.
   */
  noteMissedQuestions(currentIndex, currentOpen) {
    const context = this.rejoinContext;
    this.rejoinContext = null;
    if (!context || context.previousIndex === null) return;

    // The question open at the drop counts as missed only if it has since
    // closed without an answer from us; the server's answer history decides,
    // since an answer sent into a dying socket may never have arrived.
    const from = context.previousOpen ? context.previousIndex : context.previousIndex + 1;
    const to = currentOpen ? currentIndex - 1 : currentIndex;
    const missed = [];
    for (let i = Math.max(0, from); i <= to; i++) {
      if (!context.answered.has(i)) missed.push(i + 1);
    }
    if (missed.length === 0) return;

    this.showNotice(t('connection.missedQuestions', {
      list: i18n.formatList(missed),
      count: missed.length
    }));
  }

  handleMessage(msg) {
    switch (msg.type) {
      case 'joined':
        if (msg.practice) {
          // The room exists from now on. Putting it in the URL is what lets a
          // reload come back to this game rather than start another one; the
          // resume token below is stored under it.
          this.roomId = msg.roomId;
          this.practiceQuizId = msg.practiceQuizId;
          this.enterPracticeMode();
          history.replaceState(null, '', i18n.pageUrl(window.location.pathname, {
            practice: this.practiceQuizId,
            room: this.roomId
          }));
        }
        this.participantId = msg.participantId;
        this.resumeToken = msg.resumeToken;
        // Written now -- after the student typed a name and pressed Join --
        // and never on a bare page load.
        this.saveResumeToken();
        this.state = 'joined';
        this.questionIndex = -1;
        this.answerSubmitted = false;
        if (msg.quizTitle) this.quizTitle = msg.quizTitle;
        // Past the join screen the heading has no business still reading
        // "Join Quiz" -- from here on it names the quiz being played.
        this.setHeading(this.quizTitle || t('quiz.fallbackTitle'));
        this.showNotice(null);
        this.enterExam(msg);
        this.updateConsent(msg.recordsNamedResults, msg.consent, msg.recordResults);
        if (this.isExam) {
          this.setReconnecting(false);
          this.reconnectAttempt = 0;
          // Let into a running exam, the student gets the first question next.
          this.exam.renderLobby();
          break;
        }
        // A practice game starts at once; its first question follows.
        this.renderWaiting(t(this.practice ? 'status.starting' : 'status.waitingForStart'));
        break;

      case 'rejoined':
        clearTimeout(this.reconnectTimer);
        this.reconnectAttempt = 0;
        this.setReconnecting(false);
        this.participantId = msg.participantId;
        if (msg.practice) this.enterPracticeMode();
        if (msg.quizTitle) this.quizTitle = msg.quizTitle;
        this.setHeading(this.quizTitle || t('quiz.fallbackTitle'));
        this.rejoinContext = {
          previousIndex: this.questionIndex,
          // Also while it was closing with the question still on screen: the
          // student has not seen yet whether an answer of theirs counted.
          previousOpen: this.state === 'question' ||
            (this.state === 'closing' && this.questionView?.isOnScreen() === true),
          answered: new Set(msg.answeredQuestions)
        };
        this.enterExam(msg);
        // Back from the server, so a reload shows the choice again. On an
        // ended quiz the game_ended that follows turns it final.
        this.updateConsent(msg.recordsNamedResults, msg.consent, msg.recordResults);
        if (msg.state === 'lobby') {
          this.rejoinContext = null;
          this.state = 'joined';
          this.questionIndex = -1;
          if (this.isExam) this.exam.renderLobby();
          else this.renderWaiting(t('status.waitingForStart'));
        }
        // Otherwise the server follows up with the question, results or final
        // board, and those handlers take it from here.
        break;

      case 'rejoin_failed':
        // The token is dead -- expired, kicked, or the room is gone. Forget it
        // at once, so this page never sits retrying a credential that cannot
        // work, and offer a fresh join on the same socket.
        clearTimeout(this.reconnectTimer);
        this.reconnectAttempt = 0;
        this.exam.stop();
        this.clearResumeToken();
        this.participantId = null;
        this.questionIndex = null;
        this.answerSubmitted = false;
        this.rejoinContext = null;
        this.updateConsent(false, null);
        this.setReconnecting(false);
        this.state = 'join';
        if (this.practiceQuizId) {
          // Nothing to fall back to: a practice game cannot be joined.
          this.renderPracticeProblem(t('practice.expired'), true);
          break;
        }
        this.showNotice(t('error.rejoin_failed'));
        this.renderWaiting(t('status.checking'));
        this.requestRoomStatus(this.ws);
        break;

      case 'question': {
        if (this.rejoinContext) {
          this.showNotice(null);
          this.noteMissedQuestions(msg.questionIndex, true);
        } else if (msg.questionIndex !== this.questionIndex) {
          this.showNotice(null);
        }
        const sameQuestion = this.state === 'question' && this.questionIndex === msg.questionIndex;
        const answerWasLost = sameQuestion && this.answerSubmitted && !msg.alreadyAnswered;
        // Back on the question that was on screen when the connection dropped.
        const onScreen = sameQuestion && this.questionView.isOnScreen();
        // What this page last sent for it, before the connection dropped.
        const sent = sameQuestion ? this.submission : null;
        this.state = 'question';
        this.questionIndex = msg.questionIndex;
        // Also for a question that stays on screen: after a reconnect, this is
        // the time left as the server sees it now.
        this.setQuestionDeadline(msg);

        if (msg.alreadyAnswered) {
          // Answered, dropped, came back: the answer arrived, and may still be
          // changed. What the server holds is what counts.
          this.answerSubmitted = true;
          if (!onScreen) {
            this.renderQuestion(msg.question, msg.questionIndex, msg.totalQuestions, msg.yourAnswer);
            break;
          }
          // Whatever the student has on screen stays there; if it is not what
          // the server holds, the button offers to resubmit it.
          if (sent && !sameAnswer(sent.answer, msg.yourAnswer)) {
            this.showNotice(t('connection.changeLost'));
          }
          this.submission = {
            answer: msg.yourAnswer,
            confirmed: true,
            replaced: sent?.replaced === true && sameAnswer(sent.answer, msg.yourAnswer)
          };
          this.questionView.refresh();
          break;
        }
        if (onScreen && !this.answerSubmitted) {
          // Not answered yet: keep the question, and whatever the student had
          // already selected.
          this.questionView.showTime();
          break;
        }
        if (answerWasLost) {
          this.showNotice(t('connection.answerLost'));
        }
        this.answerSubmitted = false;
        this.renderQuestion(msg.question, msg.questionIndex, msg.totalQuestions);
        // The answer that never arrived, back on screen to be sent again.
        if (answerWasLost && sent) {
          this.questionView.setAnswer(sent.answer);
          this.questionView.refresh();
        }
        break;
      }

      case 'question_closing':
        // No more taps or Enter presses. A late answer_accepted must not
        // bring Resubmit back. A reload has no question on screen to lock.
        // Rejoin history only includes scored questions. Results will tell
        // the student whether the current answer made it in time.
        if (this.rejoinContext) {
          this.showNotice(null);
          this.noteMissedQuestions(msg.questionIndex, true);
        } else {
          // Somebody who joins only now has not missed the questions so far by
          // a connection that drops later; `joined` left the index at -1.
          this.questionIndex = msg.questionIndex;
        }
        this.state = 'closing';
        if (this.questionIndex === msg.questionIndex && this.questionView?.isOnScreen()) {
          this.questionView.close();
        } else {
          this.renderWaiting(t('status.roundClosed'));
        }
        break;

      case 'results':
        if (this.rejoinContext) {
          this.showNotice(null);
          this.noteMissedQuestions(msg.questionIndex, false);
        }
        this.state = 'results';
        this.questionIndex = msg.questionIndex;
        if (this.practice) {
          this.renderPracticeResults(msg);
        } else {
          this.renderResults(msg);
        }
        break;

      /* ---------------------------------------------- student-driven exam */

      case 'admission_pending':
        this.state = 'applicant';
        this.isExam = true;
        this.reconnectAttempt = 0;
        this.setReconnecting(false);
        this.showNotice(null);
        this.setHeading(msg.quizTitle);
        this.exam.renderApplicant();
        break;

      case 'admission_refused':
        this.state = 'fatal';
        this.showError(t('exam.admissionRefused'));
        break;

      case 'exam_question':
        this.state = 'exam';
        this.renderConsentStatus();
        this.exam.question(msg);
        break;

      case 'exam_saved':
        this.exam.view?.confirm(msg.revision);
        break;

      case 'exam_time':
        this.exam.timeChanged(msg);
        break;

      case 'exam_waiting':
        this.state = 'exam-waiting';
        this.renderConsentStatus();
        this.exam.renderWaiting(msg.endedBy);
        break;

      case 'exam_left':
        // For good, so the way back goes too.
        this.state = 'left';
        this.clearResumeToken();
        this.renderConsentStatus();
        this.exam.renderFinal(t('exam.left'));
        break;

      case 'game_ended':
        if (msg.exam) {
          // The token stays until the student leaves: a reload of the page
          // shows the results again, as long as the server has them.
          this.state = 'ended';
          this.renderConsentStatus();
          this.exam.renderResults(msg);
          break;
        }
        this.state = 'ended';
        this.rejoinContext = null;
        // Nothing left to come back to.
        this.clearResumeToken();
        // The choice is final now; say what it was, without the button.
        this.consentPending = false;
        this.renderConsentStatus();
        if (this.practice) {
          this.renderPracticeFinal(msg.summary);
        } else {
          this.renderFinalResults(msg);
        }
        break;

      case 'answer_accepted':
        // Ignore if results are already shown (e.g., question auto-ended)
        if (this.state !== 'question') break;
        if (this.submission && this.questionView.isOnScreen()) {
          // Only now "Submitted ✓": an answer sent on a connection that was
          // already dead must not look as if it had counted.
          this.submission.confirmed = true;
          this.submission.replaced = msg.replaced === true;
          this.questionView.refresh();
        } else {
          this.renderWaiting(t('status.answerSubmittedWaiting'));
        }
        break;

      case 'consent_updated':
        this.updateConsent(this.recordsNamedResults, msg.consent);
        break;

      case 'kicked':
        this.state = 'kicked';
        this.exam.stop();
        this.clearResumeToken();
        this.updateConsent(false, null);
        this.setReconnecting(false);
        this.showError(t(this.isExam ? 'exam.kicked' : 'join.kicked'));
        break;

      case 'room_status':
        this.renderJoinForm(msg);
        break;

      case 'error':
        // A version mismatch cannot be fixed by trying again.
        if (msg.code === PROTOCOL_MISMATCH) {
          this.state = 'fatal';
          clearTimeout(this.reconnectTimer);
          this.setReconnecting(false);
          this.showError(t('error.protocol_mismatch', { version: PROTOCOL_VERSION }));
          break;
        }
        // An answer that crossed the question closing -- a resubmission sent
        // as the last student answered, say. The results that closed it have
        // already replaced the question, and show which answer counted; an
        // error screen in their place would only hide that.
        if (msg.code === 'no_open_question' && this.state !== 'question') {
          break;
        }
        if (this.state === 'applicant') {
          this.admissionFailed(msg);
          break;
        }
        // Whatever it is, the question and the answer on it stay.
        if (this.state === 'exam') {
          this.exam.view.refused();
          this.showNotice(this.serverMessage(msg));
          break;
        }
        // A refused consent change (the quiz has just ended, say) belongs in
        // the notice: wiping the screen for it would cost the student the
        // final results they are looking at.
        if (this.consentPending) {
          this.consentPending = false;
          this.showNotice(this.serverMessage(msg));
          this.renderConsentStatus();
          break;
        }
        // While coming back -- "Too many connections" as a whole hall
        // reconnects, say -- the server closes the socket next, and the close
        // schedules the next attempt. The screen underneath stays as it is.
        if (this.reconnecting || (this.resumeToken && !this.participantId)) {
          break;
        }
        // A practice game that could not start: an unknown quiz, a full
        // server. The way on is the list, not this page.
        if (this.practiceQuizId && !this.participantId) {
          this.state = 'fatal';
          this.renderPracticeProblem(this.serverMessage(msg), false);
          break;
        }
        // Before joining, an error belongs next to the form -- the student can
        // fix a mistyped name and try again without reloading.
        if (this.state === 'join') {
          const errorEl = pageElement('name-error');
          if (errorEl) {
            errorEl.textContent = this.serverMessage(msg);
            errorEl.hidden = false;
            break;
          }
        }
        this.showError(this.serverMessage(msg));
        break;
    }
  }

  /** What `joined` and `rejoined` say about an exam, if this is one. */
  enterExam({ exam }) {
    this.isExam = exam !== undefined;
    if (exam) this.exam.info = exam;
  }

  /**
   * There is no more waiting to be let into the exam. If that is about the name
   * or the number of people waiting, the form is there for another try;
   * otherwise the server closes the connection next.
   */
  admissionFailed(msg) {
    this.setReconnecting(false);
    if (ADMISSION_RETRY_CODES.has(msg.code)) {
      this.state = 'join';
      this.showNotice(this.serverMessage(msg));
      this.requestRoomStatus(this.ws);
      return;
    }
    this.state = 'fatal';
    this.showError(this.serverMessage(msg));
  }

  /**
   * A server error in this page's language: by its `code` where the resource
   * files know it, else the server's own English text.
   */
  serverMessage(msg) {
    const key = `error.${msg.code}`;
    return msg.code && i18n.has(key) ? t(key, msg.params || {}) : msg.message;
  }

  /**
   * Until when the open question can be answered, by steadyNow().
   *
   * The server says how much time is left (`timeRemainingMs`, null without a
   * time limit), because a phone's clock may be minutes off. A server from
   * before that field only says when the question started, by its own clock:
   * then the phone's has to do.
   *
   * @param {object} msg A `question` message.
   */
  setQuestionDeadline({ timeRemainingMs, startTime, question }) {
    if (timeRemainingMs === undefined) {
      timeRemainingMs = question.timeLimit > 0
        ? question.timeLimit * 1000 - (Date.now() - startTime)
        : null;
    }
    this.questionDeadline = timeRemainingMs === null ? null : steadyNow() + timeRemainingMs;
  }

  /**
   * Show a question, ready to be answered. Its time left is counted down to
   * the deadline set before; see setQuestionDeadline().
   *
   * The question stays on screen once it is answered: until everybody has
   * answered (or the timer or the presenter closes it), the student may change
   * their answer and send it again, and the server takes the last one. See
   * Room.submitAnswer(). `submitted`, if given, is an answer the server already
   * holds -- a reload after answering -- shown again in that state.
   */
  renderQuestion(question, index, total, submitted) {
    // The question's markup goes into slots, apart from the page's own; see
    // quiz-markup.js.
    const markup = quizMarkupSlots();
    const timed = this.questionDeadline !== null;
    // The time left sits in Submit itself, where the student looks when
    // answering, rather than in a line of its own above the question. Hidden
    // from screen readers, which would otherwise hear the button renamed
    // every second; its name stays "Submit".
    const submitLabel = html('question.submit') +
      (timed ? ' <span class="submit__time" aria-hidden="true"></span>' : '');
    // Directly above the button, once there is an answer that may be changed.
    const resubmitNote = `<p class="callout callout--resubmit resubmit-note" id="resubmit-note" role="status" hidden>${html('question.resubmitNote')}</p>`;
    // A typed answer sits in a form, so that Enter sends it too.
    const fields = answerFields(question, markup, i18n);
    const button = `<button type="submit" class="btn btn--primary btn--full ${fields.typed ? '' : 'question__submit'}" id="submit-btn">${submitLabel}</button>`;
    const inputHtml = fields.typed
      ? `<form id="answer-form">${fields.html}${resubmitNote}${button}</form>`
      : `${fields.html}${resubmitNote}${button}`;

    markup.render(this.content, `
      <div class="question">
        <div class="question__text" id="question-text" ${markup.slot(question.text)}></div>
        ${inputHtml}
      </div>
    `);
    // In the footer, not above the question: on a phone every line up there
    // pushes Submit further down.
    this.showProgress(t('question.counter', { current: index + 1, total }));

    const submitBtn = pageElement('submit-btn');
    const note = pageElement('resubmit-note');

    const time = submitBtn.querySelector('.submit__time'); // null without a limit
    const showTime = () => {
      if (!time?.isConnected) return;
      const remaining = Math.max(0, Math.ceil((this.questionDeadline - steadyNow()) / 1000));
      time.textContent = t('question.timeLeft', { seconds: remaining });
      submitBtn.classList.toggle('submit--urgent', remaining <= 5);
    };
    if (timed) {
      showTime();
      // Until the question has been replaced, or answered -- which takes the
      // time out of the button (see refresh() below). Not until the time is
      // up: a reconnect may bring a later deadline.
      const interval = setInterval(() => {
        if (time.isConnected) showTime();
        else clearInterval(interval);
      }, 1000);
    }

    // null until this question is answered; then the last answer sent, and
    // whether the server has confirmed it. See submitAnswer().
    this.submission = null;

    /**
     * Bring the button (and the note above it) in line with the answer on
     * screen. Before the first answer: Submit, with the time left. Once
     * answered there is no time left to show -- the question may close the
     * moment the last student answers -- and the button says whether what is
     * on screen is what the server holds: "Submitted ✓" (nothing to send), or
     * Resubmit, in its own colour, once the answer has been changed. A changed
     * answer that is never resubmitted does not count, and must not look as if
     * it did.
     */
    const refresh = () => {
      if (!submitBtn.isConnected || this.state !== 'question') return;
      const submission = this.submission;
      if (submission === null) {
        submitBtn.disabled = blocked();
        return;
      }
      submitBtn.classList.remove('submit--urgent');
      submitBtn.classList.add('submit--answered');
      if (!submission.confirmed) {
        submitBtn.classList.remove('submit--resubmit', 'submit--done');
        submitBtn.textContent = t('question.sending');
        submitBtn.disabled = true;
        return;
      }
      note.hidden = false;
      const answer = readAnswer();
      const changed = !sameAnswer(answer, submission.answer);
      submitBtn.classList.toggle('submit--resubmit', changed);
      submitBtn.classList.toggle('submit--done', !changed);
      submitBtn.textContent = changed
        ? t('question.resubmit')
        : t(submission.replaced ? 'question.resubmitted' : 'question.submitted');
      submitBtn.disabled = !changed || answer === null || blocked();
    };

    // What the student has on screen; `refresh` runs whenever that changes.
    const { readAnswer, setAnswer, blocked } = fields.bind(refresh);

    const submit = () => {
      if (this.state !== 'question') return;
      const answer = readAnswer();
      if (answer === null || blocked()) return;
      const submission = this.submission;
      if (submission !== null && (!submission.confirmed || sameAnswer(answer, submission.answer))) return;
      this.submitAnswer(answer);
    };

    // The button's own form, not a lookup by id: the question's markup above
    // it may carry any id, "answer-form" included.
    const form = submitBtn.form;
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submit();
      });
    } else {
      submitBtn.addEventListener('click', submit);
    }

    this.questionView = {
      isOnScreen: () => submitBtn.isConnected,
      close() {
        note.hidden = true;
        submitBtn.disabled = true;
        submitBtn.classList.remove('submit--urgent', 'submit--answered', 'submit--resubmit', 'submit--done');
        submitBtn.classList.add('submit--closed');
        submitBtn.textContent = t('status.roundClosed');
      },
      refresh,
      setAnswer,
      showTime
    };

    if (submitted !== undefined) {
      setAnswer(submitted);
      this.submission = { answer: submitted, confirmed: true, replaced: false };
    }
    refresh();
  }

  /**
   * How the participant stands: their rank and score above the top of the
   * leaderboard -- or, in a quiz that keeps the leaderboard from its
   * participants, only what the server sent about themselves (`standing`: the
   * score, and in 'rank-only' the place). Such a quiz sends no leaderboard at
   * all, so there is nothing here that could show somebody else.
   *
   * @param {object} msg A `results` or `game_ended` message.
   * @param {number} top How many leaderboard entries to list.
   */
  renderStandings(msg, top) {
    if (msg.standing) {
      // `rank` only in 'rank-only', and null for somebody not on the board.
      const { score, rank, of: total } = msg.standing;
      const line = rank
        ? html('results.rankOfAndScore', { rank, total, score })
        : html('results.score', { score });
      return `<div class="my-stats">${line}</div>`;
    }

    const leaderboard = msg.leaderboard;
    const myEntry = leaderboard.find(e => e.id === this.participantId);
    const myRank = myEntry ? leaderboard.indexOf(myEntry) + 1 : '-';

    const listHtml = leaderboard.slice(0, top).map((entry, i) => `
      <div class="leaderboard__item ${entry.id === this.participantId ? 'leaderboard__item--highlight' : ''}">
        <span class="leaderboard__rank">${i + 1}</span>
        <span class="leaderboard__name">${escapeHtml(entry.name)}</span>
        <span class="leaderboard__score">${entry.score}</span>
      </div>
    `).join('');

    return `
        <div class="my-stats">${html('results.rankAndScore', { rank: myRank, score: myEntry ? myEntry.score : 0 })}</div>
        <div class="leaderboard">${listHtml}</div>`;
  }

  renderResults(msg) {
    const markup = quizMarkupSlots();
    markup.render(this.content, `
      <div class="results">
        <div class="question__counter">${html('results.counter', { number: msg.questionIndex + 1 })}</div>
        ${this.renderFeedback(msg.feedback, markup)}
        ${this.renderStandings(msg, 5)}
        <p class="waiting-text">${html(msg.waiting ? 'results.waitingForNext' : 'results.complete')}</p>
      </div>
    `);
  }

  /**
   * The closed question again, with how this participant's answer fared.
   * The server sends a verdict, and the correct answer (`expected`) only in a
   * quiz whose author opted in -- otherwise revealing it is the presenter's
   * call. Question text and options are server-rendered HTML (math, code), the
   * same markup renderQuestion() shows, and like there it goes into slots of
   * `markup` (see quiz-markup.js); everything else is escaped or numeric.
   */
  renderFeedback(feedback, markup) {
    // `answer` is null and `expected` absent where there is none.
    const { question, expected } = feedback;
    let detailHtml = '';
    let expectedHtml = '';
    let verdict = t('feedback.notAnswered');
    let verdictClass = 'feedback__verdict--none';
    // Right or wrong; an estimation is judged by how close it came, below.
    if (feedback.answered && question.type !== 'estimation') {
      verdict = t(feedback.isCorrect ? 'feedback.correct' : 'feedback.wrong');
      verdictClass = feedback.isCorrect ? 'feedback__verdict--correct' : 'feedback__verdict--wrong';
    }

    if (question.type === 'multiple-choice') {
      const chosen = new Set(feedback.answer);
      // Marked in words as well as by the border: colour alone would not say
      // it to everybody.
      const correct = expected ? new Set(expected.correctIndices) : null;
      detailHtml = `
        <div class="options feedback__options">
          ${question.options.map((opt, i) => `
            <div class="option feedback__option ${chosen.has(i) ? 'option--selected' : ''} ${correct?.has(i) ? 'feedback__option--expected' : ''}"><div ${markup.slot(opt)}></div>${
              correct?.has(i) ? `<span class="feedback__expected-tag">${html('feedback.expectedOption')}</span>` : ''
            }</div>
          `).join('')}
        </div>
      `;
      if (correct && correct.size === 0) {
        expectedHtml = `<div class="feedback__expected">${html('feedback.expectedNoOption')}</div>`;
      }
    } else if (question.type === 'estimation') {
      if (feedback.answered) {
        detailHtml = `
          <div class="feedback__estimate">${html('feedback.yourAnswer')} <strong>${
            i18n.formatNumber(feedback.answer)
          }</strong></div>
        `;
      }
      if (expected) {
        expectedHtml = `
          <div class="feedback__expected">${html('feedback.expectedAnswer')} <strong>${
            i18n.formatNumber(expected.correctAnswer)
          }</strong></div>
        `;
      }
      if (feedback.answered && 'band' in feedback) {
        // Scored by how far off it is, in bands -- the author's, or in a
        // practice game the defaults (see Room.estimationBandsFor()). The
        // verdict names the band, never the distance or the direction.
        const { band, points, bestBand, widestBand } = feedback;
        const inBand = band !== null;
        verdict = inBand
          ? t('feedback.bandPoints', { band: t('feedback.bandWithin', { percent: band }), count: points })
          : t('feedback.bandMissed', { percent: widestBand });
        verdictClass = inBand && bestBand ? 'feedback__verdict--correct'
          : inBand && points > 0 ? 'feedback__verdict--partial' : 'feedback__verdict--wrong';
      } else if (feedback.answered) {
        // No rank when the quiz's correct answer is unusable.
        const { rank, answerCount: count } = feedback;
        if (rank !== null) {
          if (count === 1) verdict = t('feedback.onlyEstimate');
          else if (rank === 1) verdict = t('feedback.closest', { count });
          else verdict = t('feedback.rank', { rank, count });
          // Places 1 to 3 score; equally close estimates share a place and
          // skip the ones after it (see Room.scoreQuestion()).
          verdictClass = rank <= 3 ? 'feedback__verdict--correct' : 'feedback__verdict--wrong';
        } else {
          verdict = t('feedback.recorded');
        }
      }
    } else if (question.type === 'ordering') {
      // The participant's own order. The server sends the items as they were
      // shown and the answer as positions in that list. The correct order
      // comes with it only in a quiz that shows correct answers (`expected`);
      // otherwise it is the presenter's to reveal.
      if (feedback.answered) {
        detailHtml = `
          <div class="feedback__answer">${html('feedback.yourOrder')}</div>
          ${orderingListHtml(feedback.answer, question.options, markup)}
        `;
      }
      // Not under an order that is already the correct one.
      if (expected && !feedback.isCorrect) {
        expectedHtml = `
          <div class="feedback__expected">${html('feedback.expectedOrder')}</div>
          ${orderingListHtml(expected.order, question.options, markup, 'ordering--expected')}
        `;
      }
    } else if (question.type === 'short-answer') {
      // The participant's own text: escaped, like every other participant
      // input on this page.
      if (feedback.answered) {
        detailHtml = `
          <div class="feedback__answer">${html('feedback.yourAnswer')} <strong>${escapeHtml(feedback.answer)}</strong></div>
        `;
      }
      // The presenter counted it as right after all; the results arrive
      // again, and without this the verdict would just flip.
      if (feedback.acceptedByPresenter) {
        verdict = t('feedback.acceptedByPresenter');
      }
      // The author's accepted answers, written out by the server; plain text.
      if (expected) {
        const accepted = expected.acceptedAnswers;
        expectedHtml = `
          <div class="feedback__expected">${html('feedback.expectedAccepted', { count: accepted.length })} ${
            accepted.map((a) => `<strong>${escapeHtml(a)}</strong>`).join(' · ')
          }</div>
        `;
      }
    }

    return `
      <div class="feedback">
        <div class="question__text feedback__question" ${markup.slot(question.text)}></div>
        ${detailHtml}
        <div class="feedback__verdict ${verdictClass}">${escapeHtml(verdict)}</div>
        ${expectedHtml}
      </div>
    `;
  }

  /**
   * A practice results screen: the closed question and the verdict, the score
   * so far, and the countdown to the next question -- which the student may
   * cut short. No leaderboard; there is nobody else on it.
   */
  renderPracticeResults(msg) {
    const myEntry = msg.leaderboard.find(e => e.id === this.participantId);
    const counter = html('results.counterOfTotal', { number: msg.questionIndex + 1, total: msg.totalQuestions });

    const markup = quizMarkupSlots();
    markup.render(this.content, `
      <div class="results">
        <div class="question__counter">${counter}</div>
        ${this.renderFeedback(msg.feedback, markup)}
        <div class="my-stats">${html('results.score', { score: myEntry ? myEntry.score : 0 })}</div>
        <p class="practice-countdown" id="practice-countdown" aria-live="off"></p>
        <button type="button" class="btn btn--primary btn--full" id="practice-next-btn"></button>
      </div>
    `);

    const button = pageElement('practice-next-btn');
    button.textContent = t(msg.waiting ? 'practice.nextQuestion' : 'practice.showFinalScore');
    button.addEventListener('click', () => {
      if (send(this.ws, { type: 'practice_next' })) button.disabled = true;
    });

    // No countdown while the game waits for its student to come back.
    if (msg.advanceInMs === null) return;
    const countdown = pageElement('practice-countdown');
    const deadline = Date.now() + msg.advanceInMs;
    const label = msg.waiting ? 'practice.nextQuestionIn' : 'practice.finalScoreIn';
    const tick = () => {
      // The next render replaces this element; the interval goes with it.
      if (!countdown.isConnected) {
        clearInterval(interval);
        return;
      }
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      countdown.textContent = t(label, { seconds });
    };
    const interval = setInterval(tick, 250);
    tick();
  }

  /** The end of a practice game: the tally, and where to go next. */
  renderPracticeFinal(summary) {
    const { score, maxScore, correct, total } = summary;

    this.content.innerHTML = `
      <div class="results">
        <h2>${html('results.finalHeading')}</h2>
        <div class="practice-summary__score">${i18n.formatNumber(score)} <span>${html('practice.ofPoints', { count: maxScore })}</span></div>
        <div class="my-stats">${html('practice.answeredCorrectly', { correct, count: total })}</div>
        <div class="practice-actions" id="practice-actions"></div>
      </div>
    `;
    this.appendPracticeActions(pageElement('practice-actions'), true);
  }

  /**
   * Something stopped a practice game from starting or continuing. Offers a
   * fresh start where that makes sense, and the list in any case.
   */
  renderPracticeProblem(message, offerRestart) {
    this.content.innerHTML = `
      <div class="error"></div>
      <div class="practice-actions" id="practice-actions"></div>
    `;
    this.content.querySelector('.error').textContent = message;
    this.appendPracticeActions(pageElement('practice-actions'), offerRestart);
  }

  /**
   * "Play again" and "All practice quizzes". Built with the DOM, not markup:
   * the quiz id comes from the URL, and must never be parsed as HTML.
   */
  appendPracticeActions(container, offerRestart) {
    if (offerRestart && this.practiceQuizId) {
      const again = document.createElement('a');
      again.className = 'btn btn--primary btn--full';
      again.href = i18n.pageUrl(window.location.pathname, { practice: this.practiceQuizId });
      again.textContent = t('practice.playAgain');
      container.append(again);
    }
    const list = document.createElement('a');
    list.className = 'btn btn--secondary btn--full';
    list.href = i18n.pageUrl(PRACTICE_LIST_URL);
    list.textContent = t('practice.allQuizzes');
    container.append(list);
  }

  renderFinalResults(msg) {
    this.content.innerHTML = `
      <div class="results">
        <h2>${html('results.finalHeading')}</h2>
        ${this.renderStandings(msg, 10)}
        <p class="waiting-text">${html('results.thanks')}</p>
      </div>
    `;
  }

  /**
   * Send an answer, or a changed one: the server takes the last answer that
   * arrives while the question is open. The question stays on screen, with the
   * button saying "Sending…" until the server confirms (see answer_accepted).
   */
  submitAnswer(answer) {
    if (send(this.ws, { type: 'submit_answer', questionIndex: this.questionIndex, answer })) {
      // Provisional: a socket can look open and already be dead. If the
      // answer never arrived, the rejoin's `alreadyAnswered: false` says so
      // and the question is offered again; a changed answer that never
      // arrived shows up as a `yourAnswer` other than the one sent.
      this.answerSubmitted = true;
      this.submission = { answer, confirmed: false, replaced: this.submission !== null };
      this.questionView.refresh();
    }
  }

  showError(message) {
    this.content.innerHTML = `
      <div class="error">${escapeHtml(message)}</div>
    `;
  }
}

// A module runs once the page has been parsed.
new QuizClient().init();
