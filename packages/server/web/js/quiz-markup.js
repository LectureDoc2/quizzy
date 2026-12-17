/**
 * Quiz markup -- the lecturer's question text and options -- is HTML, and it
 * may carry any id: a picture's arrowheads and gradients need them. The pages'
 * own elements have ids too, and document.getElementById() returns the first
 * element with an id, wherever it is. A question whose picture says
 * id="submit-btn" would hand the page that picture instead of its button.
 *
 * So the pages put quiz markup only into slots, elements of their own marked
 * with data-quiz-markup, and find their own elements with pageElement(), which
 * never returns one inside a slot.
 */

const SLOT = 'data-quiz-markup';

/**
 * Put quiz markup into `slot`. Parsed on its own, so an end tag the markup
 * leaves unmatched cannot close the slot and spill the rest of the markup out
 * next to the page's own elements.
 *
 * @param {Element} slot
 * @param {string} markup
 */
export function fillQuizMarkup(slot, markup) {
  slot.setAttribute(SLOT, '');
  slot.innerHTML = markup;
}

/**
 * Slots for a template of the page's own markup. `slot(markup)` is written
 * into the start tag of the (empty) element that is to hold the markup;
 * `render()` then sets the template, and only after that the markup.
 *
 *   const slots = quizMarkupSlots();
 *   slots.render(content, `<div class="question__text" ${slots.slot(text)}></div>`);
 */
export function quizMarkupSlots() {
  const markups = [];
  return {
    /** @param {string} markup @returns {string} an attribute */
    slot(markup) {
      markups.push(markup);
      return `${SLOT}="${markups.length - 1}"`;
    },
    /** @param {Element} container @param {string} template */
    render(container, template) {
      container.innerHTML = template;
      // Collected before the first slot is filled: these are the page's own.
      for (const slot of container.querySelectorAll(`[${SLOT}]`)) {
        fillQuizMarkup(slot, markups[Number(slot.getAttribute(SLOT))]);
      }
    }
  };
}

/**
 * The page's own element with this id: never one in quiz markup. A slot
 * itself is the page's, so it may have an id.
 *
 * @param {string} id
 * @returns {HTMLElement|null}
 */
export function pageElement(id) {
  for (const element of document.querySelectorAll(`[id="${id}"]`)) {
    if (!element.parentElement?.closest(`[${SLOT}]`)) return element;
  }
  return null;
}
