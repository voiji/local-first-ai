/**
 * The one module that answers "which app, on which port": is the thing
 * answering on a port actually THIS project's dev server, or something else
 * bound to the same port?
 *
 * Playwright's `webServer.reuseExistingServer: true` adopts whatever answers on
 * the port without checking it is this app. In the repo this came from, an
 * unrelated local project holding the port was treated as "the dev server is
 * up" four times; every test then talked to the wrong app, and the failures
 * read exactly like product bugs. So every reader that asks the question asks
 * it here, rather than each spelling its own marker and its own port.
 *
 * Installed by `repo-gates`. The installer cannot know what this project's
 * served HTML looks like, or which port its dev server uses, so two of the
 * three values below are YOURS to state:
 *
 *   APP_NAME      package.json `name` at install time. Used in messages only.
 *   APP_MARKERS   strings the dev server's `/` response ALWAYS contains (a
 *                 static element id in the HTML shell, the product name).
 *                 Markup, not copy, so a wording edit cannot break it. Ships
 *                 EMPTY: then no response body is judged, and
 *                 scripts/e2e-environment.mjs rests the identity check on the
 *                 listener's working directory alone, and says so.
 *   DEFAULT_PORT  the dev server's port when nothing else says otherwise.
 *                 Filled from `E2E_DEFAULT_PORT` at install, or left EMPTY,
 *                 which means unstated: the lease's stray-listener reap stays
 *                 off and scripts/e2e-full.sh refuses to guess a port.
 */
export const APP_NAME = 'local-first-ai';

/** @type {readonly string[]} */
export const APP_MARKERS = ['<title>local-first-ai playwright fixture</title>'];

/**
 * Is `body` this app's response? `null` when no marker is stated: an empty
 * list must not read as "every marker matched", which would pass any server
 * on the machine.
 *
 * @param {string} body
 * @returns {boolean | null}
 */
export function isAppResponseBody(body) {
  if (APP_MARKERS.length === 0) return null;
  return APP_MARKERS.every((m) => body.includes(m));
}

/**
 * A STRING, and read with `||` rather than `??` everywhere. An exported-but-empty
 * `E2E_PORT=` is *present* as far as `??` is concerned, so `??` passes `''`
 * through to `--port ''` and to every URL: a dev server that refuses to start,
 * described by no error mentioning the variable. Empty means unset here.
 *
 * Pick one that no other checkout on this machine uses. In the origin repo the
 * main checkout's default was 3000, the most contended port on a dev machine,
 * and an unrelated project holding it cost three separate failures in one
 * afternoon. If you use lanes (lane.sh), keep this below their port range so
 * the main checkout can never collide with a lane. `E2E_PORT` still overrides.
 */
export const DEFAULT_PORT = '3334';
