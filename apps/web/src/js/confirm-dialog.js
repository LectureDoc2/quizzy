/** Asking before something that cannot be undone. */
import { el } from './dom.js';
import { ariaReference, pageQuery } from './quiz-markup.js';

/** A button that is not a form's submit button. */
export function button(className, label) {
  const node = el('button', className, label);
  node.type = 'button';
  return node;
}

/**
 * Ask before doing something that cannot be undone, in a modal dialog.
 *
 * A native <dialog>: it traps the focus, dims the page, and closes on Escape
 * without any of that being written here. The focus starts on the button that
 * changes nothing, so that a stray Enter does not end a quiz. No <form
 * method="dialog">: the page's CSP says `form-action 'none'`.
 *
 * @param {{title: string, text: string, confirmLabel: string, cancelLabel: string, look?: string}} options
 *   `look`: the button style of the yes, `danger` unless nothing is lost by it.
 * @returns {Promise<boolean>} whether the question was answered with yes.
 */
export function confirmDialog({ title, text, confirmLabel, cancelLabel, look = 'danger' }) {
  return new Promise((resolve) => {
    const dialog = el('dialog', 'confirm-dialog');
    const heading = el('h3', 'confirm-dialog__title', title);
    heading.id = 'confirm-dialog-title';
    ariaReference(dialog, 'aria-labelledby', [heading]);
    const actions = el('div', 'confirm-dialog__actions');
    const cancel = button('btn btn--secondary', cancelLabel);
    cancel.id = 'confirm-dialog-cancel';
    const confirm = button(`btn btn--${look}`, confirmLabel);
    confirm.id = 'confirm-dialog-confirm';
    actions.append(cancel, confirm);
    dialog.append(heading, el('p', 'confirm-dialog__text', text), actions);

    // Settled by the click itself rather than by the `close` event, which the
    // browser only delivers later: the page is back as it was by the time the
    // click handler returns. What is left for `close` is Escape, a "no".
    let settled = false;
    const settle = (confirmed) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(confirmed);
    };
    cancel.addEventListener('click', () => settle(false));
    confirm.addEventListener('click', () => settle(true));
    dialog.addEventListener('close', () => settle(false));

    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

/** Take an open question back, as a "no": what it asked about has passed. */
export function dismissDialog() {
  pageQuery(document, 'dialog.confirm-dialog[open]')?.close();
}
