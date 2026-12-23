/**
 * Quiz markup -- the lecturer's question text and options -- is HTML, and it
 * may carry any id: a picture's arrowheads and gradients need them. The pages'
 * own elements have ids too, and document.getElementById() returns the first
 * element with an id, wherever it is. A question whose picture says
 * id="submit-btn" would hand the page that picture instead of its button.
 *
 * The same goes for classes and data attributes: a page that looks for
 * `button[data-move]` or `.ordering__handle` must not find one the lecturer
 * wrote. And an ARIA reference by id (aria-describedby="answer-length") names
 * the first element with that id, too.
 *
 * So the pages put quiz markup only into slots, elements of their own marked
 * with data-quiz-markup, and find their own elements with pageElement(),
 * pageQuery() and pageClosest(), which never return one inside a slot. Their
 * ARIA references are set with ariaReference().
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
 * Whether `element` is part of quiz markup. A slot itself is the page's.
 *
 * @param {Element} element
 */
export function inQuizMarkup(element) {
  return Boolean(element.parentElement?.closest(`[${SLOT}]`));
}

/**
 * The first of `root`'s descendants that matches `selector` and is the
 * page's own: root.querySelector(), passing over quiz markup.
 *
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {HTMLElement|null}
 */
export function pageQuery(root, selector) {
  for (const element of root.querySelectorAll(selector)) {
    if (!inQuizMarkup(element)) return element;
  }
  return null;
}

/**
 * The nearest of `element` and its ancestors that matches `selector` and is
 * the page's own: element.closest(), passing over quiz markup.
 *
 * @param {Element} element
 * @param {string} selector
 * @returns {HTMLElement|null}
 */
export function pageClosest(element, selector) {
  let found = element.closest(selector);
  while (found && inQuizMarkup(found)) found = found.parentElement.closest(selector);
  return found;
}

/**
 * The page's own element with this id: never one in quiz markup. A slot
 * itself is the page's, so it may have an id.
 *
 * @param {string} id
 * @returns {HTMLElement|null}
 */
export function pageElement(id) {
  return pageQuery(document, `[id="${id}"]`);
}

const ARIA_REFERENCES = {
  'aria-describedby': 'ariaDescribedByElements',
  'aria-labelledby': 'ariaLabelledByElements'
};

/**
 * Point `element`'s aria-describedby or aria-labelledby at `targets`, the
 * page's own elements, by reference rather than by id, so that an element in
 * quiz markup with the same id is never taken for one of them. A browser
 * too old for such references gets the ids.
 *
 * @param {Element} element
 * @param {'aria-describedby'|'aria-labelledby'} attribute
 * @param {Element[]} targets
 */
export function ariaReference(element, attribute, targets) {
  const property = ARIA_REFERENCES[attribute];
  if (property in element) {
    element[property] = targets;
  } else {
    element.setAttribute(attribute, targets.map((target) => target.id).join(' '));
  }
}
