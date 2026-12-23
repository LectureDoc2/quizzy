/**
 * The fields a student answers a question in, one kind per question type.
 *
 * Shared by the two ways a question gets answered: in a live quiz it is
 * submitted (quiz-client.js), in an exam it is saved as the student goes along
 * (exam-page.js). This module knows the fields and nothing about either.
 */
import { measuredLength } from '@quizzy/core/short-answer.js';
import { attachSortable } from './sortable-list.js';
import { ariaReference, pageElement, pageQuery } from './quiz-markup.js';

/**
 * How an estimate may be typed: digits with at most one decimal mark, a
 * point or a comma whatever the page's language, as students write either.
 * A space may only separate groups of three digits before the mark
 * ("1 234,5"); anywhere else it would join two numbers ("19 5" is not 195).
 * A minus may be the typographic one, and 1e30 is allowed.
 */
const ESTIMATE = /^([+\-\u2212]?)(\d{1,3}(?:[ \u00A0\u202F]\d{3})+|\d+)?(?:[.,](\d*))?(e[+-]?\d+)?$/i;

/**
 * An estimate as typed (see ESTIMATE), or null for anything else, "1.000,5"
 * included: a mark taken for the other would be off a thousandfold. Beyond
 * the largest number there is, plus or minus Infinity, which is never sent.
 */
function parseEstimate(text) {
  const match = ESTIMATE.exec(text.trim());
  if (!match) return null;
  const [, sign, whole = '', fraction = '', exponent = ''] = match;
  if (whole === '' && fraction === '') return null; // no digit, or only "e3"
  const size = Number(`${whole.replace(/\D/g, '') || '0'}.${fraction || '0'}${exponent}`);
  return sign === '' || sign === '+' ? size : -size;
}

/**
 * "Expected length: 9–18 characters", from the range the server derived from
 * the accepted answers; empty when there is none.
 */
function expectedLengthText(answerLength, t) {
  if (!answerLength) return '';
  const { min, max } = answerLength;
  return min === max
    ? t('question.expectedLengthExact', { count: min })
    : t('question.expectedLength', { min, max });
}

/**
 * @typedef {object} BoundFields
 * @property {() => number|number[]|string|null} readAnswer The answer as it
 *   stands on screen; null while there is none that could be sent.
 * @property {(answer: *) => void} setAnswer Put an earlier answer on screen.
 * @property {() => boolean} blocked Whether what is on screen cannot be sent,
 *   which the fields then say themselves.
 */

/**
 * @param {object} question As the server sends it; see publicQuestion().
 * @param {{slot: (markup: string) => string}} markup Where the options' markup
 *   goes; see quizMarkupSlots().
 * @param {object} i18n
 * @returns {{html: string, typed: boolean, bind: (onChange: () => void) => BoundFields}}
 *   `html` for the page's template; `typed` if the answer is typed, so that the
 *   fields belong into a form and Enter sends it; and `bind`, to be called once
 *   the template is on the page.
 */
export function answerFields(question, markup, i18n) {
  return FIELDS[question.type](question, markup, i18n);
}

function multipleChoice(question, markup) {
  const html = `
    <div class="options" id="options">
      ${question.options.map((opt, i) => `
        <div class="option" data-index="${i}" ${markup.slot(opt)}></div>
      `).join('')}
    </div>
  `;

  const bind = (onChange) => {
    const selected = new Set();
    const optionEls = Array.from(pageElement('options').querySelectorAll(':scope > .option'));
    optionEls.forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.index);
        if (selected.has(idx)) {
          selected.delete(idx);
          btn.classList.remove('option--selected');
        } else {
          selected.add(idx);
          btn.classList.add('option--selected');
        }
        onChange();
      });
    });
    // An empty selection is an answer too ("I don't know"), as before.
    const readAnswer = () => Array.from(selected).sort((a, b) => a - b);
    const setAnswer = (answer) => {
      selected.clear();
      for (const btn of optionEls) {
        const idx = parseInt(btn.dataset.index);
        const on = answer.includes(idx);
        if (on) selected.add(idx);
        btn.classList.toggle('option--selected', on);
      }
    };
    return { readAnswer, setAnswer, blocked: () => false };
  };
  return { html, typed: false, bind };
}

function estimation(question, markup, i18n) {
  const { t } = i18n;
  // Text with a number pad rather than type="number": that field drops a
  // decimal comma the browser's language does not use, so "19,5" was
  // sent as 195. See parseEstimate(). The iPhone's number pad has no
  // minus key: the button in front of the field changes the sign. It is
  // there for every estimate, so it says nothing about the answer.
  const html = `
    <div class="estimate">
      <button type="button" class="btn btn--secondary estimate__sign" id="answer-sign"
        aria-label="${i18n.html('question.estimateSign')}" aria-controls="answer">±</button>
      <input type="text" id="answer" class="input" placeholder="${i18n.html('question.estimatePlaceholder')}"
        inputmode="decimal" autocomplete="off" autocorrect="off" spellcheck="false" required>
    </div>
    <p class="answer-length" id="answer-reading" aria-live="polite"></p>
  `;

  const bind = (onChange) => {
    const input = pageElement('answer');
    const reading = pageElement('answer-reading');
    ariaReference(input, 'aria-describedby', [reading]);
    // Every digit as typed, with the decimal mark of the page's language;
    // as a power of ten where formatNumber() writes one.
    const digits = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 20, useGrouping: 'min2' });
    const shown = (value) => {
      const size = Math.abs(value);
      return size >= 1e15 || (size > 0 && size < 1e-6) ? i18n.formatNumber(value) : digits.format(value);
    };
    // Says how a number with a point, comma or space counts -- "1,000" is
    // 1, not a thousand -- or that what was typed is no number.
    const readable = () => {
      const value = parseEstimate(input.value);
      const problem = input.value.trim() === '' ? null
        : value === null ? 'question.estimateInvalid'
          : !Number.isFinite(value) ? 'question.estimateTooLarge' : null;
      reading.textContent = problem ? t(problem)
        : /[.,\s]/.test(input.value.trim()) ? t('question.estimateReadAs', { value: shown(value) }) : '';
      reading.classList.toggle('answer-length--exceeded', problem !== null);
      return problem === null;
    };
    const blocked = () => !readable();
    const readAnswer = () => {
      const value = parseEstimate(input.value);
      return Number.isFinite(value) ? value : null;
    };
    const setAnswer = (answer) => {
      input.value = String(answer);
      readable();
    };
    input.addEventListener('input', () => {
      readable();
      onChange();
    });
    const sign = pageElement('answer-sign');
    // The field keeps the focus, so the number pad stays open.
    sign.addEventListener('mousedown', (event) => event.preventDefault());
    sign.addEventListener('click', () => {
      const typed = input.value.trim();
      input.value = /^[-\u2212]/.test(typed) ? typed.slice(1) : `-${typed.replace(/^\+/, '')}`;
      readable();
      onChange();
    });
    return { readAnswer, setAnswer, blocked };
  };
  return { html, typed: true, bind };
}

function shortAnswer(question, markup, i18n) {
  const { t } = i18n;
  // A term, typed as the lecture spells it: autocorrect would "fix" it.
  // No maxlength attribute -- that counts the raw input, spaces included;
  // the limit is checked as the server measures it, below.
  const html = `
    <input type="text" id="answer" class="input" placeholder="${i18n.html('question.termPlaceholder')}"
      autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" required>
    <p class="answer-length" id="answer-length" aria-live="polite"></p>
  `;

  const bind = (onChange) => {
    const input = pageElement('answer');
    const hint = pageElement('answer-length');
    ariaReference(input, 'aria-describedby', [hint]);
    const expected = expectedLengthText(question.answerLength, t);

    // measuredLength() is the server's own measure (see short-answer.js),
    // so an answer this page lets through is never refused for its length.
    const fits = () => {
      const tooLong = measuredLength(input.value) > question.maxLength;
      hint.textContent = tooLong ? t('question.answerTooLong') : expected;
      hint.classList.toggle('answer-length--exceeded', tooLong);
      return !tooLong;
    };
    fits();
    const blocked = () => !fits();
    // Spacing collapsed as the server stores it, so that an answer given
    // before a reload compares equal to the same text typed again.
    const readAnswer = () => {
      const answer = input.value.replace(/\s+/g, ' ').trim();
      return answer === '' ? null : answer;
    };
    const setAnswer = (answer) => {
      input.value = answer;
      fits();
    };
    input.addEventListener('input', () => {
      fits();
      onChange();
    });
    return { readAnswer, setAnswer, blocked };
  };
  return { html, typed: true, bind };
}

function ordering(question, markup, i18n) {
  const { t } = i18n;
  // The items arrive shuffled; data-index is their place in that list,
  // which is what the server expects back. See sortable-list.js.
  const html = `
    <p class="ordering-hint" id="ordering-hint">${i18n.html('question.orderHint')}</p>
    <ol class="ordering" id="ordering" role="list">
      ${question.options.map((opt, i) => `
        <li class="ordering__item" data-index="${i}">
          <span class="ordering__handle" aria-hidden="true"></span>
          <span class="ordering__number" aria-hidden="true"></span>
          <div class="ordering__content" ${markup.slot(opt)}></div>
          <span class="ordering__moves">
            <button type="button" class="ordering__move ordering__move--up" data-move="-1" aria-label="${i18n.html('question.moveUp')}"></button>
            <button type="button" class="ordering__move ordering__move--down" data-move="1" aria-label="${i18n.html('question.moveDown')}"></button>
          </span>
        </li>
      `).join('')}
    </ol>
    <p class="ordering__status visually-hidden" id="ordering-status" aria-live="polite"></p>
  `;

  const bind = (onChange) => {
    const status = pageElement('ordering-status');
    const list = pageElement('ordering');
    ariaReference(list, 'aria-describedby', [pageElement('ordering-hint')]);
    const sortable = attachSortable(list, {
      onMove: (item, position, total) => {
        const text = pageQuery(item, '.ordering__content').textContent.replace(/\s+/g, ' ').trim();
        status.textContent = t('question.movedTo', {
          item: text.length > 60 ? `${text.slice(0, 59)}…` : text,
          position: position + 1,
          total
        });
        onChange();
      }
    });
    const readAnswer = () => sortable.order();
    const setAnswer = (answer) => sortable.setOrder(answer);
    return { readAnswer, setAnswer, blocked: () => false };
  };
  return { html, typed: false, bind };
}

const FIELDS = {
  'multiple-choice': multipleChoice,
  estimation,
  'short-answer': shortAnswer,
  ordering
};
