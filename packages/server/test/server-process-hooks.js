/**
 * Preloaded (`node --import`) into the server process that
 * server-process.test.js starts, never into a real one.
 *
 * - SIGUSR2 plants an uncaught exception and an unhandled rejection, to show
 *   that the server's last-resort handlers keep it running.
 * - SIGTERM exits cleanly, so that Node writes the coverage data, unless the
 *   server installed a SIGTERM handler of its own (it does when it keeps
 *   practice statistics, to flush them first).
 */
process.on('SIGUSR2', () => {
  setTimeout(() => { throw new Error('planted exception'); });
  Promise.reject(new Error('planted rejection'));
});

process.on('SIGTERM', () => {
  if (process.listenerCount('SIGTERM') === 1) process.exit(0);
});
