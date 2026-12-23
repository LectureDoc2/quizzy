import { appendFileSync } from 'node:fs';

/**
 * One short JSON line per decision, shared by the publisher and the backend.
 * Only operational fields belong here. Detailed diagnostics stay in the journal.
 * Reopen on each update so rotation needs no restart.
 */
export function logPracticeUpdate(path, event) {
  if (!path) return;
  try {
    appendFileSync(path, JSON.stringify({ time: new Date().toISOString(), ...event }) + '\n', { mode: 0o600 });
  } catch (error) {
    console.warn('Cannot write the practice update log:', error.message);
  }
}
