/**
 * Shared by the Node properties and the phone quiz sampler. Each intensive
 * test file prints its own seed. Pass FUZZ_SEED to replay that file.
 */
import { randomInt } from 'node:crypto';
import * as fc from 'fast-check';

export const intensive = process.env.QUIZ_INTENSIVE === '1';
export const seed = Number(process.env.FUZZ_SEED ?? (intensive ? randomInt(2 ** 31) : 261218));
const numRuns = Number(process.env.FUZZ_RUNS ?? (intensive ? 1000 : 200));
if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(numRuns) || numRuns < 1) {
  throw new Error('Expected integer FUZZ_SEED and positive integer FUZZ_RUNS');
}
if (intensive) console.log(`Replay with FUZZ_SEED=${seed} FUZZ_RUNS=${numRuns} pnpm test:fuzz`);
fc.configureGlobal({ numRuns, seed });
