/**
 * What a student sees of a student-driven exam, from the lobby to the results.
 *
 * A live quiz shows the question the whole room is on. In an exam every student
 * works alone: one question at a time, forwards only, against one clock. The
 * server holds the answers and the clock; this page shows them. It saves what is
 * on screen as it changes, so that an empty battery or the end of the time costs
 * nothing, and says "saved" only once the server has said so.
 *
 * QuizClient (quiz-client.js) owns the connection and passes the exam's messages
 * on. Correct answers are not in this page before the exam is over for
 * everybody: the server does not send them.
 */
import { answerFields } from './answer-fields.js';
import { button, confirmDialog, dismissDialog } from './confirm-dialog.js';
import { el } from './dom.js';
import { pageElement, quizMarkupSlots } from './quiz-markup.js';
import { steadyNow } from './steady-clock.js';

/** How long after the last change an answer is saved. */
const SAVE_DELAY_MS = 500;

/** From here on the time left is shown in seconds, and said aloud once. */
const LAST_MINUTES_MS = 5 * 60_000;
const LAST_MINUTE_MS = 60_000;

/** What is not saved by then is saved now, rather than half a second later. */
const FLUSH_BEFORE_END_MS = 2000;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class ExamPage {
  /**
   * @param {object} page
   * @param {HTMLElement} page.content Where the exam's screens go.
   * @param {object} page.i18n
   * @param {(message: object) => boolean} page.send False if there is no
   *   connection right now.
   * @param {(message: string|null) => void} page.showNotice
   * @param {(feedback: object, markup: object) => string} page.renderFeedback
   *   A closed question with its verdict, as in a live quiz.
   */
  constructor({ content, i18n, send, showNotice, renderFeedback }) {
    this.content = content;
    this.i18n = i18n;
    this.t = i18n.t;
    this.send = send;
    this.showNotice = showNotice;
    this.renderFeedback = renderFeedback;
    this.info = null; // { minutes, showCorrectAnswers }
    this.view = null; // the open question; see renderQuestion()
    this.deadline = null;
    this.clock = null;
    // Leaving for another app may be the last this page hears of the student.
    document.addEventListener('visibilitychange', () => this.view?.save());
  }

  /** Whether the student is working on a question right now. */
  get working() {
    return this.view !== null;
  }

  /** The time left, as the server says; by steadyNow() from here on. */
  setTime(timeRemainingMs) {
    this.deadline = steadyNow() + timeRemainingMs;
  }

  /** No question is open any more. */
  stop() {
    clearInterval(this.clock);
    this.view?.close();
    this.view = null;
    dismissDialog();
  }

  /** A paragraph per rule, for the lobby. */
  rules() {
    const { minutes, showCorrectAnswers } = this.info;
    return [
      this.t('exam.ruleTime', { count: minutes }),
      this.t('exam.ruleForward'),
      this.t('exam.ruleSaved'),
      this.t('exam.ruleEnd'),
      this.t(showCorrectAnswers ? 'exam.ruleResults' : 'exam.ruleScore')
    ];
  }

  /** Joined, and the exam has not started yet: how it is going to work. */
  renderLobby() {
    this.stop();
    const list = el('ul', 'exam-rules');
    list.append(...this.rules().map((rule) => el('li', null, rule)));
    const heading = el('p', 'exam-lead', this.t('exam.waitingForStart'));
    heading.setAttribute('role', 'status');
    this.content.replaceChildren(el('div', 'spinner'), heading, list, this.leaveButton('exam.leaveLobby', {
      title: this.t('exam.leaveLobbyTitle'),
      text: this.t('exam.leaveLobbyText')
    }));
  }

  /** The exam is running, and the lecturer has yet to let this student in. */
  renderApplicant() {
    this.stop();
    const status = el('p', 'exam-lead', this.t('exam.admissionPending'));
    status.setAttribute('role', 'status');
    this.content.replaceChildren(
      el('div', 'spinner'), status, el('p', 'waiting-text', this.t('exam.admissionHint'))
    );
  }

  /**
   * The lecturer has changed how much time there is.
   *
   * @param {{minutes: number, timeRemainingMs: number|null}} msg
   */
  timeChanged({ minutes, timeRemainingMs }) {
    this.info = { ...this.info, minutes };
    if (timeRemainingMs === null) {
      this.renderLobby();
      return;
    }
    this.setTime(timeRemainingMs);
    this.showNotice(this.t('exam.timeChanged', { count: minutes }));
    this.view?.tick();
  }

  /**
   * The question the server says is open. After a dropped connection that may
   * be the one on screen: then what the student has done meanwhile stays, and is
   * saved if the server has something else.
   */
  question(msg) {
    this.setTime(msg.timeRemainingMs);
    if (this.view?.position === msg.position) {
      this.view.resume(msg.yourAnswer);
      return;
    }
    this.stop();
    this.showNotice(null);
    this.renderQuestion(msg);
  }

  renderQuestion({ question, position, totalQuestions, yourAnswer }) {
    const { t, i18n } = this;
    const markup = quizMarkupSlots();
    const fields = answerFields(question, markup, i18n);
    const last = position + 1 === totalQuestions;
    const counter = i18n.html('question.counter', { current: position + 1, total: totalQuestions });
    const actions = `
      <p class="exam-saved" id="exam-saved"></p>
      ${last ? '' : `<button type="submit" class="btn btn--primary btn--full" id="exam-next">${i18n.html('exam.next')}</button>
      <p class="exam-hint">${i18n.html('exam.nextHint')}</p>`}
      <button type="button" class="btn ${last ? 'btn--primary' : 'btn--secondary'} btn--full" id="exam-end">${i18n.html('exam.end')}</button>
    `;
    // `novalidate`: the fields are `required`, but going on without an answer is
    // allowed here -- after asking.
    markup.render(this.content, `
      <div class="question">
        <div class="exam-bar">
          <span id="exam-position" tabindex="-1">${counter}</span>
          <span class="exam-bar__time" id="exam-time"></span>
        </div>
        <p class="visually-hidden" id="exam-time-status" role="status"></p>
        <div class="question__text" id="question-text" ${markup.slot(question.text)}></div>
        ${fields.typed ? `<form id="answer-form" novalidate>${fields.html}${actions}</form>` : `${fields.html}${actions}`}
      </div>
    `);

    const next = pageElement('exam-next');
    const end = pageElement('exam-end');
    const saved = pageElement('exam-saved');
    const time = pageElement('exam-time');
    const timeStatus = pageElement('exam-time-status');

    // What the server has, or null; what was last sent, and its number.
    let confirmed = yourAnswer;
    let sent = yourAnswer;
    let revision = 0;
    let timer = null;
    let leaving = null; // 'next' or 'end' once the student has gone on
    // An order nobody has touched is the one the page made up, not an answer.
    let touched = yourAnswer !== null;

    const { readAnswer, setAnswer, blocked } = fields.bind(() => {
      touched = true;
      refresh();
      clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY_MS);
    });

    /** The answer as it would count now: null for none. */
    const current = () => {
      if (!touched || blocked()) return null;
      const answer = readAnswer();
      return Array.isArray(answer) && answer.length === 0 ? null : answer;
    };

    const refresh = () => {
      const answer = current();
      const done = same(answer, confirmed);
      saved.textContent = !done ? t('exam.saving') : t(answer === null ? 'exam.notAnswered' : 'exam.saved');
      saved.classList.toggle('exam-saved--done', done && answer !== null);
      for (const control of [next, end]) if (control) control.disabled = leaving !== null;
    };

    const save = () => {
      clearTimeout(timer);
      const answer = current();
      if (leaving !== null || same(answer, sent)) return;
      if (this.send({ type: 'exam_answer', position, answer, revision: revision + 1 })) {
        revision++;
        sent = answer;
      }
    };

    /** Go on, or end the exam: the answer goes along, and that was that. */
    const leave = (how) => {
      if (leaving !== null) return;
      clearTimeout(timer);
      if (!this.send({ type: how === 'next' ? 'exam_next' : 'exam_end', position, answer: current() })) {
        this.showNotice(t('exam.noConnection'));
        return;
      }
      leaving = how;
      refresh();
    };

    const goOn = async () => {
      if (current() === null && !await confirmDialog({
        title: t('exam.nextTitle'),
        text: t(question.type === 'ordering' ? 'exam.nextUnorderedText' : 'exam.nextText'),
        confirmLabel: t('exam.nextConfirm'),
        cancelLabel: t('exam.stay')
      })) return;
      leave('next');
    };

    const finish = async () => {
      const unseen = totalQuestions - position - 1;
      const text = [
        unseen > 0 ? t('exam.endUnseen', { count: unseen }) : null,
        current() === null ? t('exam.endUnanswered') : null,
        t('exam.endText')
      ].filter(Boolean).join(' ');
      if (await confirmDialog({
        title: t('exam.endTitle'), text, confirmLabel: t('exam.endConfirm'), cancelLabel: t('exam.stay')
      })) leave('end');
    };

    end.addEventListener('click', finish);
    const form = end.form;
    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      // Enter in the last question's field: there is no next one to go to.
      if (next) goOn();
      else finish();
    });
    if (!form) next?.addEventListener('click', goOn);

    let shownRemaining = Infinity;
    const tick = () => {
      const remaining = Math.max(0, this.deadline - steadyNow());
      time.textContent = this.timeText(remaining);
      time.classList.toggle('exam-bar__time--urgent', remaining <= LAST_MINUTE_MS);
      for (const mark of [LAST_MINUTES_MS, LAST_MINUTE_MS]) {
        if (shownRemaining > mark && remaining <= mark && remaining > mark - 10_000) {
          timeStatus.textContent = t('exam.minutesLeft', { count: mark / 60_000 });
        }
      }
      shownRemaining = remaining;
      if (remaining <= FLUSH_BEFORE_END_MS) save();
      // The server ends the exam and says so; until then nothing more counts.
      this.content.inert = remaining === 0;
    };

    this.view = {
      position,
      save,
      tick,
      confirm: (number) => {
        if (number !== revision) return;
        confirmed = sent;
        refresh();
      },
      resume: (answer) => {
        // The request to end got lost with the connection; that has to be the
        // student's decision again.
        if (leaving === 'end') this.showNotice(t('exam.endLost'));
        leaving = null;
        confirmed = answer;
        sent = answer;
        refresh();
        save();
        tick();
      },
      /** What was sent was no answer to the server: say so, and let them go on. */
      refused: () => {
        leaving = null;
        refresh();
      },
      close: () => {
        clearTimeout(timer);
        this.content.inert = false;
      }
    };

    if (yourAnswer !== null) setAnswer(yourAnswer);
    refresh();
    tick();
    this.clock = setInterval(tick, 500);

    // The button that led here was at the end of the page, the new question
    // starts at the top.
    window.scrollTo(0, 0);
    pageElement('exam-position').focus({ preventScroll: true });
  }

  /** "42 min left", and in the last five minutes "4:59 left". */
  timeText(remainingMs) {
    if (remainingMs > LAST_MINUTES_MS) {
      return this.t('exam.minutesLeft', { count: Math.ceil(remainingMs / 60_000) });
    }
    const seconds = Math.ceil(remainingMs / 1000);
    return this.t('exam.timeLeft', {
      time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    });
  }

  /**
   * This student is done, others are not: nothing can be shown yet.
   *
   * @param {'student'|'time'|'lecturer'} endedBy
   */
  renderWaiting(endedBy) {
    this.stop();
    this.showNotice(null);
    const { t } = this;
    const results = this.info.showCorrectAnswers;
    const status = el('p', 'exam-lead', t(`exam.endedBy.${endedBy}`));
    status.setAttribute('role', 'status');
    this.content.replaceChildren(
      status,
      el('p', 'waiting-text', t(results ? 'exam.waitForResults' : 'exam.waitForScore')),
      el('div', 'spinner'),
      this.leaveButton('exam.leave', {
        title: t('exam.leaveTitle'),
        text: t(results ? 'exam.leaveText' : 'exam.leaveTextScore')
      })
    );
    window.scrollTo(0, 0);
  }

  /** A way out that cannot be taken by accident: it is a final one. */
  leaveButton(label, question) {
    const leave = button('btn btn--secondary btn--full exam-leave', this.t(label));
    leave.id = 'exam-leave';
    leave.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        confirmLabel: this.t('exam.leaveConfirm'), cancelLabel: this.t('exam.stay'), ...question
      });
      if (!confirmed) return;
      if (this.send({ type: 'exam_leave' })) leave.disabled = true;
      else this.showNotice(this.t('exam.noConnection'));
    });
    return leave;
  }

  /**
   * Everybody is done: this student's score, and, if the quiz shows them, all
   * questions again with their own and the correct answer.
   *
   * Sent again if the lecturer accepts a short answer afterwards.
   */
  renderResults({ score, maxScore, review, revised }) {
    this.stop();
    const { i18n, t } = this;
    if (score === undefined) {
      this.renderFinal(t('exam.calledOff'));
      return;
    }
    this.showNotice(revised ? t('exam.revised') : null);
    const markup = quizMarkupSlots();
    markup.render(this.content, `
      <div class="results">
        <h2>${i18n.html('exam.resultHeading')}</h2>
        <div class="exam-score">${i18n.html('exam.score', { score, count: maxScore })}</div>
        ${review ? `<ol class="exam-review" role="list">${review.map((feedback, i) => `
          <li>
            <div class="question__counter">${i18n.html('question.counter', { current: i + 1, total: review.length })}</div>
            ${this.renderFeedback(feedback, markup)}
          </li>`).join('')}</ol>` : ''}
        <div id="exam-actions"></div>
      </div>
    `);
    pageElement('exam-actions').append(this.leaveButton('exam.close', {
      title: t('exam.closeTitle'), text: t('exam.closeText'), confirmLabel: t('exam.closeConfirm')
    }));
    if (!revised) window.scrollTo(0, 0);
  }

  /** The last thing this page says. */
  renderFinal(text) {
    this.stop();
    this.showNotice(null);
    const status = el('p', 'exam-lead', text);
    status.setAttribute('role', 'status');
    this.content.replaceChildren(status);
  }
}
