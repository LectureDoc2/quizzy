/**
 * The settings every property-based test shares. Import it before the first
 * fc.assert().
 *
 *   FUZZ_RUNS=20000   cases per property; 200 by default
 *   FUZZ_SEED=1234    replay a failure; a fresh seed every run by default
 *
 * fast-check prints the seed, the path and the smallest input that still
 * fails. Run again with FUZZ_SEED and the same FUZZ_RUNS to see it again.
 */
import fc from 'fast-check';

fc.configureGlobal({
  numRuns: Number(process.env.FUZZ_RUNS) || 200,
  ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {})
});
