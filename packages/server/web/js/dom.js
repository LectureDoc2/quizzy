/**
 * Helpers the pages' scripts share: elements, files, the clipboard and the
 * WebSocket. build.js bundles them into each page's script, as it does
 * i18n.js. The <ld-quiz> component is a package of its own and keeps its own.
 */

/** The element with this id. */
export const $ = (id) => document.getElementById(id);

/**
 * A new element. `text` goes in through textContent, so a caller cannot
 * insert markup by accident.
 *
 * @param {string} tag
 * @param {string} [className]
 * @param {string|number} [text]
 */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Save `text` as a file: a page can do that only by clicking a link. */
export function download(fileName, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el('a');
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoking at once is safe: the click has already started the download.
  URL.revokeObjectURL(url);
}

/**
 * Copy `text` to the clipboard. False if the browser refuses (no permission,
 * no secure context); the caller then offers the text to copy by hand.
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The WebSocket endpoint of the server that served this page. */
export const socketUrl = () => `${window.location.origin.replace(/^http/, 'ws')}/ws`;

/**
 * Send `message` if the socket is open. A socket that is still connecting
 * would throw; one that has closed would drop the message without a word.
 *
 * @returns {boolean} Whether it was sent.
 */
export function send(ws, message) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(message));
  return true;
}
