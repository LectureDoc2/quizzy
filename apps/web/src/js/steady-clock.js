/**
 * A clock for countdowns: milliseconds from an arbitrary start.
 *
 * Neither of the browser's clocks will do alone. `Date.now()` jumps when a
 * phone corrects its time, and a countdown with it. `performance.now()` never
 * jumps, but on everything except Windows it stands still while the device
 * sleeps, so a student unlocking their phone would see too much time left.
 *
 * So `performance.now()` counts, and a page coming back from the background --
 * a locked phone hides it -- adds what that clock missed, by `Date.now()`.
 */
let hiddenAt = null; // both clocks, when the page was last hidden
let missed = 0;

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = { date: Date.now(), steady: performance.now() };
  } else if (hiddenAt) {
    const away = performance.now() - hiddenAt.steady;
    missed += Math.max(0, Date.now() - hiddenAt.date - away);
    hiddenAt = null;
  }
});

export function steadyNow() {
  return performance.now() + missed;
}
