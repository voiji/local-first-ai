/**
 * Preloaded for every `bun test` run by `bunfig.toml`. The unit suite needs no
 * network, and this file is what makes that a property the suite enforces.
 *
 * It replaces `globalThis.fetch` with a function that records the requested URL
 * and rejects without opening a socket. A global `afterEach` then fails the
 * current test, naming each URL. A test that swallows the rejection
 * (`try { ... } catch {}`) therefore still goes red.
 *
 * A request that fires after its own test has ended is charged to the test
 * that is running at that moment, or to the `afterAll` below when no test is.
 *
 * A test may install its own `globalThis.fetch` stub and restore it: the stub
 * is not the network, and the restore puts this guard back.
 *
 * Not covered: `Bun.fetch` (a separate, read-only function), `node:http`,
 * `node:https`, web sockets and raw sockets. Nothing in `src/` uses them.
 *
 * To keep a router off the network, see `tests/helpers/offline-provider.ts`.
 *
 * It also loads `tests/helpers/unexpected-listener-errors.ts`, because
 * `bunfig.toml` preloads this file only.
 */
import { afterAll, afterEach } from 'bun:test';
import { offlineFetch } from './offline-provider';
import './unexpected-listener-errors';

const attempts: string[] = [];

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    attempts.push(urlOf(input));
    return offlineFetch(input, init);
  },
  { preconnect: (): void => {} },
);

function failOnAttempts(when: string): void {
  const urls = attempts.splice(0);
  if (urls.length === 0) return;
  throw new Error(
    `Network request ${when}: ${urls.join(', ')}. The unit suite must not reach the network: ` +
      'give the provider a custom fetch (see tests/helpers/offline-provider.ts).',
  );
}

afterEach(() => failOnAttempts('during this test'));
afterAll(() => failOnAttempts('after the last test ended'));
