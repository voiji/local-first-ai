/**
 * Preloaded through `tests/helpers/no-network.ts`. Fails a test in which the
 * router reported a listener error that the test did not expect.
 *
 * The router catches an error that a listener throws and reports it
 * (`reportListenerError` in `src/signal.ts`). Bun is a server runtime, so
 * the report goes to `console.error`, and a test would pass over it. So this
 * wraps `console.error`, keeps each report of a listener error, and a global
 * `afterEach` fails the current test with those errors. A test that expects
 * one records it with `recordReported` (`tests/helpers/reported.ts`), which
 * replaces `console.error` while it records, so this sees nothing.
 *
 * The guard knows only when a report came, not which test caused it. An
 * error reported after its test ended (from a timer or a promise that the
 * test left running) fails the NEXT test, or `afterAll` after the last one.
 * So the failure message keeps the stack of each report: the stack names the
 * listener that threw, and that is the real source.
 */
import { afterAll, afterEach } from 'bun:test';
import { LISTENER_ERROR_MESSAGE } from '../../src/signal';

const reports: unknown[] = [];
const real = console.error;
console.error = (...args: unknown[]): void => {
  if (args[0] === LISTENER_ERROR_MESSAGE) reports.push(args[1]);
  real(...args);
};

/** The stack of an Error, which names where it was thrown; else the value as text. */
function describeReport(err: unknown): string {
  return err instanceof Error && err.stack !== undefined ? err.stack : String(err);
}

function failOnReports(when: string): void {
  const errors = reports.splice(0);
  if (errors.length === 0) return;
  throw new Error(
    `The router reported ${errors.length} listener error(s) ${when}. ` +
      'A test that expects one records it with recordReported (tests/helpers/reported.ts). ' +
      'An earlier test that left a timer or a promise running can be the source: read the stacks.\n\n' +
      errors.map(describeReport).join('\n\n'),
  );
}

afterEach(() => failOnReports('during this test, or after the previous test ended'));
afterAll(() => failOnReports('after the last test ended'));
