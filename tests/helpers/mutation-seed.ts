/**
 * Preloaded by the Stryker test command in `stryker.config.json`, and by nothing else.
 *
 * fast-check picks a new random seed on every run. Under mutation testing that makes
 * the score a function of the seed: a mutant that one seed kills, the next seed lets
 * live, and the ratchet in `scripts/check-mutation.mjs` then moves with no change to
 * the tree. A fixed seed makes a mutation run a deterministic function of the tree.
 *
 * The normal `bun test` run keeps random seeds, so it still explores new inputs.
 */
import * as fc from 'fast-check';

fc.configureGlobal({ seed: 20261204 });
