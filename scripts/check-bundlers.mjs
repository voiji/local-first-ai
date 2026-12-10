#!/usr/bin/env node
/**
 * THE WEBLLM EXAMPLE BUNDLES FOR THE BROWSER AS README.md SAYS.
 *
 * Usage: node scripts/check-bundlers.mjs   (after `bun run build`: it bundles dist/)
 *
 * `examples/bundlers/webllm/main.ts` imports `ai-router` and `ai-router/webllm`.
 * The check bundles it in memory, with the esbuild and the Vite that are in
 * node_modules, and holds three facts of the README:
 *
 *   1. Plain esbuild (`--bundle --platform=browser --format=esm`) fails on the
 *      Node module `url` when the installed `@mlc-ai/web-llm` holds the call
 *      `require('u' + 'rl')` (0.2.83 holds it, 0.2.84 and later do not), and
 *      passes when it does not. Both branches print `ok`, because the README
 *      item is scoped to 0.2.83. So a move of the lockfile to 0.2.84 or later
 *      keeps this check green: it does not tell anyone that the README item
 *      and the `--external:url` runs can go.
 *   2. esbuild with `--external:url`, with and without `--splitting`, passes,
 *      and the output imports `url` with no static `import`. The call that
 *      stays is `__require("url")`, behind `typeof document === 'undefined' &&
 *      typeof location === 'undefined'`, so a page never reaches it.
 *   3. `vite build` passes with no configuration.
 *
 * Each build must take `ai-router` from dist/, through the self-reference of
 * the package, and never from src/. `examples/tsconfig.json` maps `ai-router`
 * to src/ for the type check, so the esbuild runs pass an empty tsconfig.
 *
 * What this check does not see: that the page runs. That needs Google Chrome
 * and a model download, so it is a manual check:
 * `scripts/measure/bundle-page.mjs` and docs/lanes/webllm-bundle.md.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import { ROOT } from './lib/repo-root.mjs';

const APP = join(ROOT, 'examples/bundlers/webllm');
const ENTRY = join(APP, 'main.ts');
const WEBLLM = join(ROOT, 'node_modules/@mlc-ai/web-llm');

const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.error(`FAIL ${msg}`);
};
const pass = (msg) => console.log(`ok   ${msg}`);

const webllmVersion = JSON.parse(readFileSync(join(WEBLLM, 'package.json'), 'utf8')).version;
const holdsUrlRequire = readFileSync(join(WEBLLM, 'lib/index.js'), 'utf8').includes("require('u' + 'rl')");
console.log(`@mlc-ai/web-llm ${webllmVersion}: ${holdsUrlRequire ? 'holds' : 'does not hold'} require('u' + 'rl')`);

/** One esbuild run in memory. Returns the error texts, or the output and the inputs. */
async function bundle(extra) {
  try {
    const r = await esbuild({
      entryPoints: [ENTRY],
      bundle: true,
      platform: 'browser',
      format: 'esm',
      outdir: join(APP, 'out'),
      write: false,
      metafile: true,
      logLevel: 'silent',
      tsconfigRaw: '{}',
      ...extra,
    });
    return { ok: true, files: r.outputFiles, inputs: Object.keys(r.metafile.inputs) };
  } catch (e) {
    return { ok: false, errors: (e.errors ?? [{ text: String(e) }]).map((x) => x.text) };
  }
}

/** The library inputs of a build: every one must be in dist/, none in src/. */
function checkInputs(label, inputs) {
  const own = inputs.filter((p) => !p.includes('node_modules/'));
  const fromSrc = own.filter((p) => p.startsWith('src/') || p.includes('/src/'));
  const fromDist = own.filter((p) => p.startsWith('dist/') || p.includes('/dist/'));
  if (fromSrc.length > 0) fail(`${label}: bundled ${fromSrc.length} file(s) from src/, for example ${fromSrc[0]}`);
  else if (fromDist.length === 0) fail(`${label}: bundled no file from dist/; run \`bun run build\` first`);
  else pass(`${label}: ai-router came from dist/ (${fromDist.length} files)`);
}

const STATIC_URL_IMPORT = /\bimport\s*(?:[\w*{}\s,]+from\s*)?["']url["']|\bimport\(\s*["']url["']\s*\)/;

// 1. Plain esbuild.
const plain = await bundle({});
if (holdsUrlRequire) {
  if (plain.ok) fail('plain esbuild passed, but web-llm holds the url require: the README says it fails');
  else if (!plain.errors.some((t) => t.includes('"url"')))
    fail(`plain esbuild failed for another reason: ${plain.errors.join(' | ')}`);
  else pass(`plain esbuild fails on url, as README.md says: ${plain.errors[0]}`);
} else if (!plain.ok) {
  fail(`plain esbuild failed with web-llm ${webllmVersion}: ${plain.errors.join(' | ')}`);
} else {
  pass(`plain esbuild passes with web-llm ${webllmVersion}`);
  checkInputs('plain esbuild', plain.inputs);
}

// 2. The README workaround, with and without code splitting.
for (const [label, extra] of [
  ['esbuild --external:url', { external: ['url'] }],
  ['esbuild --external:url --splitting', { external: ['url'], splitting: true }],
]) {
  const r = await bundle(extra);
  if (!r.ok) {
    fail(`${label} failed: ${r.errors.join(' | ')}`);
    continue;
  }
  const withImport = r.files.filter((f) => STATIC_URL_IMPORT.test(f.text));
  if (withImport.length > 0) fail(`${label}: ${withImport[0].path} imports "url" statically; a page would not load`);
  else pass(`${label} passes; ${r.files.length} file(s), no static import of "url"`);
  checkInputs(label, r.inputs);
}

// 3. vite build, no configuration file.
try {
  const out = await viteBuild({
    root: APP,
    configFile: false,
    logLevel: 'silent',
    build: { write: false, sourcemap: true, chunkSizeWarningLimit: Number.POSITIVE_INFINITY },
  });
  const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => o.output);
  const sources = chunks
    .filter((c) => c.type === 'asset' && c.fileName.endsWith('.js.map'))
    .flatMap((c) => JSON.parse(String(c.source)).sources)
    .map((s) => join(APP, s).slice(ROOT.length + 1));
  pass(`vite build passes; ${chunks.filter((c) => c.type === 'chunk').length} chunks`);
  checkInputs('vite build', sources);
} catch (e) {
  fail(`vite build failed: ${e?.message ?? e}`);
}

if (failures.length > 0) {
  console.error(`check-bundlers: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('check-bundlers: all checks pass');
