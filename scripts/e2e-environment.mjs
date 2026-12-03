/**
 * Two questions about the ENVIRONMENT a sweep runs in, asked at the two moments
 * they can still change the outcome. Both exist because, in the repo this came
 * from, a sweep whose dev server died mid-run wrote an e2e stamp claiming
 * `94 passed, 300 failed`: a verdict about a tree that was never measured, and
 * exactly the forgery `scripts/check-e2e-freshness.mjs` exists to refuse.
 *
 * BEFORE (the CLI, `--serves <port>`): is the thing on this port OUR app from
 * THIS worktree? Playwright's `webServer.reuseExistingServer: true` adopts
 * whatever answers. Measured the same day: another project's dev server on the
 * port answering `404 text/plain` cost a 120-second `config.webServer` timeout
 * and produced a 724-byte log naming nothing. A globalSetup identity check runs
 * AFTER Playwright's webServer wait, so in that failure it never runs at all.
 * This asks before Playwright starts, and it asks one question a globalSetup
 * cannot: not merely "this app's dev server" but "the one whose cwd is this
 * worktree", because the stamp names a COMMIT and a sibling checkout's dev
 * server serves a different one while passing every marker.
 *
 * AFTER (`environmentFailure`): did the server stay up? A suite that lost its
 * server reports hundreds of failures that are indistinguishable, in the
 * counts, from a catastrophic regression. The counts are not a verdict then;
 * they are a description of a dead socket.
 *
 * WHY THE MARKERS AND THE PORT ARE NOT SPELLED HERE. `scripts/app-identity.mjs`
 * owns them for every reader. Re-typing either here would be a second
 * derivation of one fact, so this imports them.
 */

import { execFileSync } from 'node:child_process';
import { APP_NAME, DEFAULT_PORT, isAppResponseBody } from './app-identity.mjs';

/**
 * Error text that means "nothing was listening", not "the app is wrong".
 *
 * MEASURED in the origin repo, not imagined: every entry was taken from the
 * logs of real sweeps, and nothing is here that was not observed:
 *
 * - `ERR_CONNECTION_REFUSED` — the browser's form, from `page.goto`. 299 of one
 *   run's 300 failures, 380 of another's 381.
 * - `ECONNREFUSED` — Node's form, from `apiRequestContext.get`. Exactly ONE
 *   failure in each of those runs, from a spec that fetches the served markup
 *   rather than driving a page. With it, both runs are 100% environmental; a
 *   set holding only the browser form would have called them 99.7% and left a
 *   single "real" failure to be explained.
 * - `from config.webServer` — Playwright's own top-level error when the server
 *   never came up at all: `Timed out waiting 120000ms from config.webServer.`
 *   That run has zero tests and so zero failing tests; it is caught through
 *   `report.errors`, not through any spec.
 *
 * MATCHED AGAINST ERROR TEXT ONLY, never a title, so a spec NAMED after one of
 * these strings is not misread as environmental. The remaining hole is a spec
 * that deliberately ASSERTS one of these strings and fails: its error would
 * carry the text. If one is written, this classifier refuses the whole run's
 * stamp rather than misreport it: loud and wrong in the safe direction, not
 * silent.
 */
/**
 * Each entry is a LABEL and the substrings that must ALL appear in one error's
 * text. A conjunction rather than a flat list of strings, because the fourth
 * signature cannot be expressed as one substring without swallowing a real
 * regression — see its comment.
 *
 * @type {{label: string, needles: string[], because: string}[]}
 */
export const ENV_SIGNATURES = [
  {
    label: 'ERR_CONNECTION_REFUSED',
    needles: ['ERR_CONNECTION_REFUSED'],
    because: 'the dev server stopped answering during this run',
  },
  {
    label: 'ECONNREFUSED',
    needles: ['ECONNREFUSED'],
    because: 'the dev server stopped answering during this run',
  },
  {
    label: 'from config.webServer',
    needles: ['from config.webServer'],
    because:
      'the dev server never answered on the port Playwright waits for ' +
      '(webServer.command must start it on E2E_PORT, and nothing names that port in the timeout)',
  },
  {
    // Measured on Playwright 1.63.0: with `reuseExistingServer: false` it stops
    // before any test runs when the port is taken, whoever holds it. That is exit 1
    // with 0 failures, which the stamp check would otherwise call "found no tests".
    label: 'port already used',
    needles: ['is already used'],
    because:
      'something already holds the port and webServer.reuseExistingServer is false ' +
      '(stop it or set E2E_PORT to a free port; only `true` adopts a server already up)',
  },
  {
    // MEASURED in the origin repo (a Vite app): four of seven failures in one
    // sweep were `Failed to fetch dynamically imported module:
    // /node_modules/.vite/deps/<dep>.js?v=<hash>`. Re-run alone, the same specs
    // passed.
    //
    // WHY THE PATH IS PART OF THE SIGNATURE, and not just the message. On its
    // own, "Failed to fetch dynamically imported module" is exactly what a
    // GENUINELY broken import produces — a deleted module, a typo in a
    // specifier, a bad build. Classifying that as environmental would refuse
    // the stamp for a real regression and tell nobody, which is the same
    // forgery as stamping one, pointing the other way. `/.vite/deps/` is
    // Vite's own pre-bundled dependency cache: a URL under it exists because
    // the server built it at startup, so failing to FETCH one means the server
    // did not deliver a file it demonstrably has. That is transport, not
    // resolution. A project not served by Vite never produces the path, so the
    // entry cannot fire there.
    label: 'dynamic import of a pre-bundled dep',
    needles: ['dynamically imported module', '/.vite/deps/'],
    because:
      'the server did not deliver a pre-bundled dependency it had already built ' +
      '(transport, not resolution — a genuinely broken import fails on a different path)',
  },
];

/**
 * The slice of Playwright's JSON report this file reads — declared rather than
 * asserted at the use site: the report is bytes from another program, so the
 * shape it is PARSED into is the claim, and every field is optional because a
 * reporter that dropped one must read as absent rather than crash the gate
 * that refuses.
 *
 * @typedef {{message?: string}} ReportError
 * @typedef {{results?: {status?: string, error?: ReportError, errors?: ReportError[]}[]}} ReportTest
 * @typedef {{file?: string, line?: number, ok?: boolean, tests?: ReportTest[]}} ReportSpec
 * @typedef {{suites?: ReportSuite[], specs?: ReportSpec[]}} ReportSuite
 * @typedef {ReportSuite & {errors?: ReportError[]}} Report
 */

/** @param {string} text */
const signatureIn = (text) => ENV_SIGNATURES.find((sig) => sig.needles.every((n) => text.includes(n))) ?? null;

/**
 * Why a run that printed `text` failed, when the cause is its environment: for a
 * caller that has output and no JSON report (the red-arm recorder).
 * @param {string} text
 * @returns {string | null}
 */
export const environmentCause = (text) => signatureIn(text)?.because ?? null;

/**
 * Every spec in a Playwright JSON report, however deeply the suites nest.
 * @param {ReportSuite} node
 * @returns {Generator<ReportSpec>}
 */
function* specsOf(node) {
  for (const child of node.suites ?? []) yield* specsOf(child);
  for (const spec of node.specs ?? []) yield spec;
}

/**
 * All error text a spec produced, across its tests and their results.
 * @param {ReportSpec} spec
 */
function errorTextOf(spec) {
  const parts = [];
  for (const test of spec.tests ?? []) {
    for (const result of test.results ?? []) {
      if (result.error?.message) parts.push(result.error.message);
      for (const e of result.errors ?? []) if (e.message) parts.push(e.message);
    }
  }
  return parts.join('\n');
}

/**
 * Was this run's verdict destroyed by its environment?
 *
 * THE THRESHOLD IS ONE, and that is a decision rather than an omission. A
 * single connection refusal means the dev server was not answering while a test
 * ran — so that test's failure says nothing about the code, and neither does
 * any count taken after it, because nothing establishes when the server came
 * back. The two measured bad runs sat at 300/300 and 381/381; the good run sat
 * at 0. Any threshold in (0%, 100%] gives those three the same verdict, so the
 * choice is not knife-edge and it is taken at the fail-closed end: the cost of
 * being wrong here is one re-run, and the cost of being wrong the other way is
 * a stamped false regression, which is what happened.
 *
 * @param {Report} report a parsed Playwright JSON report
 * @returns {null | {failed: number, envFailed: number, counts: Record<string, number>, examples: string[], topLevel: string[]}}
 */
export function environmentFailure(report) {
  /** @type {Record<string, number>} */
  const counts = {};
  const examples = [];
  const topLevel = [];
  let failed = 0;
  let envFailed = 0;

  for (const err of report.errors ?? []) {
    const sig = signatureIn(err.message ?? '');
    if (sig) {
      counts[sig.label] = (counts[sig.label] ?? 0) + 1;
      topLevel.push((err.message ?? '').split('\n')[0].trim());
    }
  }
  for (const spec of specsOf(report)) {
    if (spec.ok !== false) continue;
    failed += 1;
    const sig = signatureIn(errorTextOf(spec));
    if (!sig) continue;
    envFailed += 1;
    counts[sig.label] = (counts[sig.label] ?? 0) + 1;
    if (examples.length < 3) examples.push(`${spec.file ?? '?'}:${spec.line ?? '?'} — ${sig.label}`);
  }

  if (envFailed === 0 && topLevel.length === 0) return null;
  return { failed, envFailed, counts, examples, topLevel };
}

/**
 * The refusal text, kept here so the gate and its inversion test read one copy.
 * @param {NonNullable<ReturnType<typeof environmentFailure>>} found
 */
export function environmentFailureReport(found) {
  const tally = Object.entries(found.counts)
    .map(([sig, n]) => `${sig} x${n}`)
    .join(', ');
  // THE CAUSE IS PER SIGNATURE, not one sentence for all of them. This line used
  // to read "the dev server stopped answering", which is true of three
  // signatures and FALSE of the fourth: a pre-bundled dep that fails to fetch
  // comes from a server that is answering. A refusal that misnames its own
  // reason sends the reader to the wrong place, and this file's whole purpose is
  // that a refusal says what it actually found.
  const causes = [
    ...new Set(
      Object.keys(found.counts).map(
        (label) => ENV_SIGNATURES.find((sig) => sig.label === label)?.because ?? 'the environment failed',
      ),
    ),
  ];
  const lines = [
    `ENVIRONMENT FAILURE, NO VERDICT — ${causes.join('; and ')} (${tally}).`,
    found.failed > 0
      ? `  ${found.envFailed} of ${found.failed} failing tests are that, not a regression. ` +
        `A suite whose server died measured nothing about this tree, so its counts are ` +
        `not a result to record.`
      : `  No test ever ran, so there is nothing to record.`,
  ];
  for (const t of found.topLevel) lines.push(`  playwright: ${t}`);
  for (const e of found.examples) lines.push(`  e.g. ${e}`);
  lines.push('  Re-run the sweep. Nothing about the code is claimed either way.');
  return lines.join('\n');
}

// ── CLI: --serves <port> ───────────────────────────────────────────────────
// Exit codes, because the caller branches on them rather than on prose:
//   0  a listener answers on the port, it is this app, and it is THIS worktree
//   3  nothing is listening — the caller should start its own
//   1  something is listening that must not be swept against (says which, and why)
//   2  no port: none was passed and DEFAULT_PORT is unstated
if (process.argv.includes('--serves')) {
  const port = process.argv[process.argv.indexOf('--serves') + 1] || DEFAULT_PORT;
  if (!port) {
    console.error('e2e-environment: no port to check — pass one after --serves, set E2E_PORT,');
    console.error('  or state DEFAULT_PORT in scripts/app-identity.mjs.');
    process.exit(2);
  }
  /** @param {string} cmd @param {string[]} args */
  const sh = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };
  /** @param {string[]} lines @returns {never} */
  const refuse = (lines) => {
    for (const l of lines) console.error(l);
    process.exit(1);
  };

  const root = sh('git', ['rev-parse', '--show-toplevel']);
  const pid = sh('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).split('\n')[0];
  if (!pid) {
    console.log(`e2e-environment: nothing is listening on :${port}.`);
    process.exit(3);
  }
  const command = sh('ps', ['-o', 'command=', '-p', pid]);
  // `lsof -d cwd -Fn` prints `p<pid>` then `n<path>`; the `n` line is the cwd.
  const cwd = (
    sh('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'])
      .split('\n')
      .find((l) => l.startsWith('n')) ?? ''
  ).slice(1);

  let body = '';
  try {
    const res = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(5_000) });
    body = await res.text();
  } catch (err) {
    refuse([
      `e2e-environment: pid ${pid} holds :${port} but did not answer an HTTP GET: ${String(err)}`,
      `  command: ${command}`,
      `  Free the port, or point this run somewhere else with E2E_PORT.`,
    ]);
  }
  const isApp = isAppResponseBody(body);
  if (isApp === false) {
    refuse([
      `e2e-environment: pid ${pid} holds :${port} and it is NOT ${APP_NAME}.`,
      `  command: ${command}`,
      `  cwd:     ${cwd || '(unknown)'}`,
      `  first 200 bytes of its reply: ${JSON.stringify(body.slice(0, 200))}`,
      `  Playwright's reuseExistingServer would adopt this and every test would talk to it —`,
      `  measured in the origin repo: a 120s config.webServer timeout and a 724-byte log, with`,
      `  nothing in it naming the cause. Stop that process, or set E2E_PORT to a free port.`,
    ]);
  }
  // FAILS CLOSED when the cwd cannot be read: an unverifiable checkout is the
  // case this check exists for. A sibling worktree's dev server passes every
  // identity marker and serves a DIFFERENT commit, and the stamp names a commit.
  // With no marker stated it is also the ONLY identity check, and a foreign
  // project's server fails it the same way.
  if (cwd !== root) {
    refuse([
      isApp
        ? `e2e-environment: pid ${pid} on :${port} is a ${APP_NAME} dev server, but not THIS worktree's.`
        : `e2e-environment: pid ${pid} on :${port} is not running from THIS worktree.`,
      `  its cwd:   ${cwd || '(could not be read — refusing rather than assuming)'}`,
      `  this tree: ${root}`,
      `  command:   ${command}`,
      `  The stamp names a commit; a sibling checkout serves a different one while passing`,
      `  every identity marker. Stop it, or set E2E_PORT to a free port.`,
    ]);
  }
  console.log(
    `e2e-environment: :${port} is served by this worktree's dev server (pid ${pid}).` +
      (isApp === null
        ? ' No APP_MARKERS are stated in scripts/app-identity.mjs, so its response body was not' +
          " checked; identity rests on the listener's working directory alone."
        : ''),
  );
  process.exit(0);
}
