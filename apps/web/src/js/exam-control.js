/**
 * The control view's part for a student-driven exam: the clock, who is where,
 * who waits to be let in, and -- once everybody is done -- the short answers to
 * look over.
 *
 * While the exam is running it shows no question, no answer and no score: the
 * control window is easily on the projector, and there is nothing in them the
 * lecturer could act on yet. The server does not send them either.
 *
 * QuizControl (quiz-control.js) owns the connection and everything both kinds of
 * quiz have in common: the header, the leaderboard and the export.
 */
import { button, confirmDialog } from './confirm-dialog.js';
import { el } from './dom.js';
import { ariaReference } from './quiz-markup.js';

/** The longest an exam may take for anybody; the server's own limit. */
const MAX_TOTAL_MINUTES = 600;

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "1:02:15" or "42:15". */
function clockText(ms) {
  const seconds = Math.ceil(ms / 1000);
  const two = (n) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return `${hours > 0 ? `${hours}:${two(minutes)}` : minutes}:${two(seconds % 60)}`;
}

/** What letting somebody in would mean; see Room.seatFor(). */
const SEAT_TEXT = {
  new: 'New: starts from the beginning, with the time that is left.',
  away: 'Has a seat, but no connection: continues where they were.',
  connected: 'This student is connected right now. Let them in only if you see that it is them: ' +
    'they continue on the new device, and the other one is disconnected.',
  ended: 'Their exam has already ended: they only get to see the results.'
};

/**
 * Ask for the extra minutes in total, or null if the lecturer changes nothing.
 *
 * @param {{title: string, minutes: number, extra: number, hint: string}} options
 *   `minutes` is what they have without the extra time, `extra` the current one.
 * @returns {Promise<number|null>}
 */
function askExtraMinutes({ title, minutes, extra, hint }) {
  return new Promise((resolve) => {
    const dialog = el('dialog', 'confirm-dialog');
    const heading = el('h3', 'confirm-dialog__title', title);
    ariaReference(dialog, 'aria-labelledby', [heading]);
    const form = el('form');
    const label = el('label', 'extra-time__label', 'Extra minutes in total');
    const input = el('input', 'input');
    input.type = 'number';
    input.id = 'extra-minutes';
    input.min = '0';
    input.max = String(MAX_TOTAL_MINUTES - minutes);
    input.step = '1';
    input.required = true;
    input.value = String(extra);
    label.htmlFor = input.id;
    const total = el('p', 'confirm-dialog__text');
    const describe = () => {
      const value = input.valueAsNumber;
      total.textContent = input.validity.valid
        ? `${minutes} + ${value} = ${plural(minutes + value, 'minute')} in total, counted from the start of the exam. ${hint}`
        : `A whole number from 0 to ${MAX_TOTAL_MINUTES - minutes}.`;
    };
    const actions = el('div', 'confirm-dialog__actions');
    const cancel = button('btn btn--secondary', 'Cancel');
    const set = el('button', 'btn btn--primary', 'Set');
    set.id = 'extra-minutes-set';
    actions.append(cancel, set);
    form.append(label, input, total, actions);
    dialog.append(heading, form);

    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(value);
    };
    input.addEventListener('input', describe);
    cancel.addEventListener('click', () => settle(null));
    dialog.addEventListener('close', () => settle(null));
    // The page's CSP says `form-action 'none'`; the browser still checks the
    // field, and Enter works.
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      settle(input.valueAsNumber);
    });

    describe();
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}

export class ExamControl {
  /**
   * @param {HTMLElement} panel
   * @param {(message: object) => void} send
   */
  constructor(panel, send) {
    this.panel = panel;
    this.send = send;
    this.progress = null; // the last exam_progress
    this.receivedAt = 0;
    this.rows = new Map(); // participant id -> the parts of their row
    this.requests = new Map(); // request id -> { item, seat }
    this.clock = setInterval(() => this.renderTime(), 1000);
    this.build();
  }

  stop() {
    clearInterval(this.clock);
  }

  build() {
    // Fixed skeleton, like renderControl()'s: names and numbers go in through
    // textContent only.
    this.panel.innerHTML = `
      <div class="control__panel">
        <div class="panel status-panel">
          <div class="status-item"><span class="status-label">State:</span><span class="status-value" data-part="state"></span></div>
          <div class="status-item"><span class="status-label">Time left:</span><span class="status-value exam-clock" data-part="time"></span></div>
          <div class="status-item"><span class="status-label">Students:</span><span class="status-value" data-part="counts"></span></div>
        </div>
        <div class="actions-panel">
          <button type="button" class="btn btn--success" data-part="start">Start Exam</button>
          <div class="actions-row">
            <button type="button" class="btn btn--secondary" data-part="time-for-all">Extra time for all…</button>
            <button type="button" class="btn btn--danger" data-part="end">End Exam</button>
          </div>
        </div>
      </div>
      <div class="panel admissions-panel" data-part="admissions" hidden>
        <h3>Waiting to be let in</h3>
        <p class="participants-hint">Check who it is before you let somebody in.</p>
        <ul class="participants-list" data-part="admissions-list"></ul>
      </div>
      <div class="panel participants-panel">
        <h3>Students</h3>
        <p class="participants-hint" data-part="hint"></p>
        <p class="empty" data-part="nobody">Nobody has joined yet</p>
        <ul class="participants-list" data-part="students"></ul>
      </div>
    `;
    this.parts = {};
    for (const part of this.panel.querySelectorAll('[data-part]')) this.parts[part.dataset.part] = part;
    this.parts.start.addEventListener('click', () => this.start());
    this.parts.end.addEventListener('click', () => this.end());
    this.parts['time-for-all'].addEventListener('click', () => this.extraTime(null));
  }

  /** @param {object} progress An `exam_progress` message. */
  update(progress) {
    this.progress = progress;
    this.receivedAt = Date.now();
    const { state, participants } = progress;
    const count = (...statuses) => participants.filter((p) => statuses.includes(p.status)).length;
    const running = state === 'exam';
    const { parts } = this;

    parts.state.textContent = { lobby: 'not started', exam: 'running', ended: 'ended' }[state];
    parts.counts.textContent = state === 'lobby'
      ? `${plural(participants.length, 'student')} joined`
      : [
        `${count('working')} working`,
        `${count('ended')} finished`,
        ...(count('left') > 0 ? [`${count('left')} left`] : [])
      ].join(' · ');
    parts.start.hidden = state !== 'lobby';
    parts.start.disabled = participants.length === 0;
    parts['time-for-all'].hidden = state === 'ended';
    parts.end.hidden = !running;
    parts.hint.textContent = {
      lobby: 'Check the names before you start: the results are filed under them, and a name can be used only once. ' +
        'Whoever comes after the start has to be let in by you.',
      exam: 'Students without a connection can come back to their exam on their own as long as there is time left. ' +
        'On another device they join under the same name, and you let them in.',
      ended: 'The exam is over. The scores and the results file are below.'
    }[state];
    this.renderTime();
    this.renderAdmissions(progress.admissions);
    this.renderStudents(participants);
  }

  /** What is left of a time the server gave, by this page's clock. */
  remaining(ms) {
    return Math.max(0, ms - (Date.now() - this.receivedAt));
  }

  renderTime() {
    if (!this.progress) return;
    const { state, minutes, extraMinutes, timeRemainingMs, participants } = this.progress;
    const { time } = this.parts;
    if (state === 'ended') {
      time.textContent = '–';
      return;
    }
    if (state === 'lobby') {
      time.textContent = extraMinutes > 0
        ? `${minutes} + ${extraMinutes} minutes, from the start`
        : `${plural(minutes, 'minute')}, from the start`;
      return;
    }
    // Longer than the others: those whose extra time is still running.
    const longer = participants.filter((p) => p.extraMinutes > 0 && p.timeRemainingMs !== undefined);
    time.textContent = clockText(this.remaining(timeRemainingMs)) +
      (longer.length > 0 ? ` (${longer.length} with extra time)` : '');
    for (const p of longer) this.rows.get(p.id)?.showTime();
  }

  /**
   * Those asking to be let in. Rows are added and removed, never rebuilt: the
   * list is updated while the lecturer is about to press one of its buttons.
   */
  renderAdmissions(admissions) {
    const list = this.parts['admissions-list'];
    const waiting = new Set(admissions.map((request) => request.id));
    for (const [id, { item }] of this.requests) {
      if (waiting.has(id)) continue;
      item.remove();
      this.requests.delete(id);
    }
    for (const { id, name, seat } of admissions) {
      let request = this.requests.get(id);
      if (!request) {
        const item = el('li', 'participants-list__item admission');
        const what = el('span', 'admission__seat');
        const who = el('span', 'participants-list__name', name);
        who.append(what);
        const admit = button('btn btn--primary btn--small', 'Let in');
        admit.setAttribute('aria-label', `Let ${name} in`);
        const refuse = button('btn btn--secondary btn--small', 'Refuse');
        refuse.setAttribute('aria-label', `Refuse ${name}`);
        request = { item, what, seat };
        // What is on screen when the button is pressed is what is agreed to;
        // the server does nothing if it is no longer true.
        admit.addEventListener('click', () => {
          this.send({ type: 'admit_participant', requestId: id, seat: request.seat });
        });
        refuse.addEventListener('click', () => this.send({ type: 'refuse_participant', requestId: id }));
        item.append(who, admit, refuse);
        list.append(item);
        this.requests.set(id, request);
      }
      request.seat = seat;
      request.what.textContent = SEAT_TEXT[seat];
      request.item.classList.toggle('admission--connected', seat === 'connected');
    }
    this.parts.admissions.hidden = admissions.length === 0;
  }

  /** Everybody, by name. Updated in place, for the same reason. */
  renderStudents(participants) {
    const list = this.parts.students;
    this.parts.nobody.hidden = participants.length > 0;
    const present = new Set(participants.map((p) => p.id));
    for (const [id, row] of this.rows) {
      if (present.has(id)) continue;
      row.item.remove();
      this.rows.delete(id);
    }
    const sorted = [...participants].sort((a, b) => a.name.localeCompare(b.name));
    let after = null;
    for (const participant of sorted) {
      let row = this.rows.get(participant.id);
      if (!row) {
        row = this.studentRow(participant);
        this.rows.set(participant.id, row);
      }
      row.update(participant);
      const place = after ? after.nextSibling : list.firstChild;
      if (place !== row.item) list.insertBefore(row.item, place);
      after = row.item;
    }
  }

  studentRow({ id, name }) {
    const item = el('li', 'participants-list__item');
    const state = el('span', 'participants-list__state');
    const extra = button('btn btn--secondary btn--small', 'Time…');
    extra.setAttribute('aria-label', `Extra time for ${name}`);
    const remove = button('btn btn--secondary btn--small participants-list__remove', 'Remove');
    remove.setAttribute('aria-label', `Remove ${name}`);
    item.append(el('span', 'participants-list__name', name), state, extra, remove);

    let participant = null;
    extra.addEventListener('click', () => this.extraTime(participant));
    remove.addEventListener('click', () => this.remove(participant));

    const showTime = () => {
      const { status, connected, position, extraMinutes, timeRemainingMs } = participant;
      const { totalQuestions } = this.progress;
      const where = {
        waiting: 'joined',
        working: `question ${position + 1} of ${totalQuestions}`,
        ended: 'finished',
        left: 'finished and left',
        removed: 'removed'
      }[status];
      state.textContent = [
        where,
        ...(extraMinutes > 0 ? [`+${extraMinutes} min`] : []),
        ...(extraMinutes > 0 && timeRemainingMs !== undefined ? [`${clockText(this.remaining(timeRemainingMs))} left`] : []),
        ...(!connected && (status === 'working' || status === 'waiting') ? ['no connection'] : [])
      ].join(' · ');
    };

    return {
      item,
      showTime,
      update: (next) => {
        participant = next;
        const over = this.progress.state === 'ended';
        const { status, connected } = next;
        const open = status === 'working' || status === 'waiting';
        item.classList.toggle('participants-list__item--reconnecting', open && !connected);
        item.classList.toggle('participants-list__item--removed', status === 'removed');
        extra.hidden = over || !open;
        remove.hidden = over || status === 'removed';
        showTime();
      }
    };
  }

  async start() {
    const { participants } = this.progress;
    const away = participants.filter((p) => !p.connected).length;
    const confirmed = await confirmDialog({
      title: `Start the exam for ${plural(participants.length, 'student')}?`,
      text: (away > 0 ? `${away} of them ${away === 1 ? 'has' : 'have'} no connection right now; their time runs as well. ` : '') +
        'The time starts for everybody at once. Whoever joins later has to be let in by you.',
      confirmLabel: 'Start exam',
      cancelLabel: 'Not yet',
      look: 'success'
    });
    if (confirmed) this.send({ type: 'start_game' });
  }

  async end() {
    const working = this.progress.participants.filter((p) => p.status === 'working').length;
    const waiting = this.progress.admissions.length;
    const confirmed = await confirmDialog({
      title: 'End the exam for everybody?',
      text: `${plural(working, 'student is', 'students are')} still working. Their exams end now, with the answers they have given. ` +
        (waiting > 0 ? `${plural(waiting, 'person is', 'people are')} waiting to be let in, and will not be. ` : '') +
        'Then everybody gets their results. This cannot be undone.',
      confirmLabel: 'End exam',
      cancelLabel: 'Keep going'
    });
    if (confirmed) this.send({ type: 'end_game' });
  }

  /** @param {object|null} participant null for everybody */
  async extraTime(participant) {
    const { minutes, extraMinutes: forAll } = this.progress;
    const extra = await askExtraMinutes(participant
      ? {
        title: `Extra time for ${participant.name}`,
        minutes: minutes + forAll,
        extra: participant.extraMinutes,
        hint: 'The results have to wait until this student is done.'
      }
      : {
        title: 'Extra time for everybody',
        minutes,
        extra: forAll,
        hint: 'Extra time you gave single students comes on top.'
      });
    if (extra === null) return;
    this.send({ type: 'exam_extra_time', participantId: participant ? participant.id : null, minutes: extra });
  }

  async remove(participant) {
    const lobby = this.progress.state === 'lobby';
    const confirmed = await confirmDialog({
      title: `Remove ${participant.name}?`,
      text: lobby
        ? 'They are disconnected, and the name becomes free again.'
        : 'Their exam ends now, and they do not get to see any results. What they answered stays in the results file, ' +
          'marked as removed. If you let somebody in under this name again, they start from the beginning. ' +
          'You do not need this for a student who has lost their connection or changes the device.',
      confirmLabel: 'Remove',
      cancelLabel: 'Keep'
    });
    if (confirmed) this.send({ type: 'kick_participant', participantId: participant.id });
  }
}
