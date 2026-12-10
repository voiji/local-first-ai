/**
 * Preloaded through `tests/helpers/no-network.ts`. Fails a test in which the
 * router reported a listener error that the test did not expect.
 *
 * The router catches an error that a listener throws and reports it
 * (`reportListenerError` in `src/signal.ts`). Bun has no `document`, so the
 * report goes to `console.error`, and a test would pass over it. So this
 * wraps `console.error`, keeps each report of a listener error, and a global
 * `afterEach` fails the current test with those errors. A test that expects
 * one records it with `recordReported` (`tests/helpers/reported.ts`), which
 * replaces `console.error` while it records, so this sees nothing.
 */
import { afterAll, afterEach } from 'bun:test';
import { LISTENER_ERROR_MESSAGE } from '../../src/signal';

const reports: unknown[] = [];
const real = console.error;
console.error = (...args: unknown[]): void => {
  if (args[0] === LISTENER_ERROR_MESSAGE) reports.push(args[1]);
  real(...args);
};

function failOnReports(when: string): void {
  const errors = reports.splice(0);
  if (errors.length === 0) return;
  throw new Error(
    `The router reported ${errors.length} listener error(s) ${when}: ${errors.map(String).join('; ')}. ` +
      'A test that expects one records it with recordReported (tests/helpers/reported.ts).',
  );
}

afterEach(() => failOnReports('during this test'));
afterAll(() => failOnReports('after the last test ended'));
