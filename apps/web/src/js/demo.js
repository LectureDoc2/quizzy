/**
 * The demo page: puts each demo quiz into an `<ld-quiz>` element.
 *
 * The quizzes are written once, in quizzes/demo/, which the build publishes at
 * /demo-quizzes/. Each `.demo-quiz` placeholder names its file in `data-quiz`
 * (and carries `data-encrypted` for an encrypted one); this script fetches the
 * file and hands its text to the component, exactly as a deck would carry it in
 * the `quiz` attribute. So the quiz a visitor runs is, byte for byte, the file
 * the page offers for download, and no copy in the markup can drift from it.
 *
 * The component reads its attributes when it is connected, so they are set
 * before the element goes into the page.
 *
 * test/demo-page.test.js checks that every file named here exists and follows
 * the page's rules; test/browser/demo-page.test.js that each one loads.
 */

async function mount(slot) {
  try {
    const response = await fetch(slot.dataset.quiz);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const quiz = document.createElement('ld-quiz');
    if ('encrypted' in slot.dataset) quiz.setAttribute('encrypted', '');
    quiz.setAttribute('quiz', (await response.text()).trim());
    slot.replaceChildren(quiz);
  } catch (error) {
    console.error(`loading the demo quiz ${slot.dataset.quiz} failed`, error);
    const message = document.createElement('p');
    message.className = 'message message--error';
    message.textContent = 'This demo could not be loaded. Reload the page to try again.';
    slot.replaceChildren(message);
  }
}

document.querySelectorAll('.demo-quiz[data-quiz]').forEach(mount);
