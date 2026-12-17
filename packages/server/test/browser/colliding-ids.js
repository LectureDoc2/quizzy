/**
 * Quiz markup that carries every id a page uses for its own elements, for the
 * tests that check a page never takes the lecturer's element for its own (see
 * web/js/quiz-markup.js). The ids are read from the page's HTML and script, so
 * one added later is covered without changing the tests.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));

/**
 * Every id the given files under web/ write (id="…", element.id = "…") or
 * look up (pageElement('…')).
 *
 * @param {...string} files paths relative to web/
 * @returns {string[]}
 */
export function pageIds(...files) {
  const ids = new Set();
  for (const file of files) {
    const source = readFileSync(WEB + file, 'utf8');
    for (const [, id] of source.matchAll(/\bid="([a-z][\w-]*)"/g)) ids.add(id);
    for (const [, id] of source.matchAll(/\.id = ['"]([a-z][\w-]*)['"]/g)) ids.add(id);
    for (const [, id] of source.matchAll(/pageElement\(\s*['"]([a-z][\w-]*)['"]\s*\)/g)) ids.add(id);
  }
  return [...ids];
}

/**
 * A tiny picture for each id, after end tags that close nothing in the markup
 * itself: parsed together with the page's markup, they would close the
 * element meant to hold it, and the pictures would land among the page's own
 * elements.
 *
 * @param {string[]} ids
 */
export function collidingMarkup(ids) {
  return '</span></div></li></ol></div></div>' +
    ids.map((id) => `<svg id="${id}" width="1" height="1"></svg>`).join('');
}

/**
 * Run in the page: whether every element with one of `ids` that quiz markup
 * brought along is still inside the element that holds quiz markup.
 */
export function strayPictures(ids) {
  return ids.flatMap((id) => [...document.querySelectorAll(`svg[id="${id}"]`)])
    .filter((svg) => !svg.parentElement.closest('[data-quiz-markup]'))
    .map((svg) => svg.id);
}

/**
 * The accessible name and description the browser gives the first element
 * matching `selector`: what a screen reader announces. Chromium only.
 *
 * @param {import('playwright').Page} page
 * @param {string} selector
 */
export async function accessibleText(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    return { name: nodes[0].name?.value ?? '', description: nodes[0].description?.value ?? '' };
  } finally {
    await cdp.detach();
  }
}
