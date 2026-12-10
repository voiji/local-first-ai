#!/usr/bin/env node
/**
 * THE WEBLLM EXAMPLE BUNDLES FOR THE BROWSER AS README.md SAYS.
 *
 * Usage: node scripts/check-bundlers.mjs   (after `bun run build`: it bundles dist/)
 *
 * `examples/bundlers/webllm/main.ts` imports `local-first-ai` and `local-first-ai/webllm`.
 * The check bundles it in memory, with the esbuild and the Vite that are in
 * node_modules, and holds two facts of the README:
 *
 *   1. Plain esbuild (`--bundle --platform=browser --format=esm`) passes, with
 *      and without `--splitting`. No flag is needed. `@mlc-ai/web-llm` 0.2.83
 *      called the Node module `url`, and esbuild stopped on it with
 *      `Could not resolve "url"`. Version 0.2.84 and later do not hold that
 *      call, and package.json asks for `^0.2.89`. If the installed web-llm
 *      holds the call again, this check fails and says so. The `--splitting`
 *      run stays because README.md tells a user to split code to keep the
 *      engine out of the first download, and that build can fail by itself.
 *   2. `vite build` passes with no configuration.
 *
 * Each build must take `local-first-ai` from dist/, through the self-reference of
 * the package, and never from src/. `examples/tsconfig.json` maps `local-first-ai`
 * to src/ for the type check, so the esbuild runs pass an empty tsconfig.
 *
 * What this check does not see: that the page runs. That needs Google Chrome
 * and a model download, so it is a manual check:
 * `scripts/measure/bundle-page.mjs` and docs/lanes/webllm-bundle.md.
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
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
console.log(`@mlc-ai/web-llm ${webllmVersion}`);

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
  else pass(`${label}: local-first-ai came from dist/ (${fromDist.length} files)`);
}

// 1. Plain esbuild, with and without code splitting.
for (const [label, extra] of [
  ['plain esbuild', {}],
  ['plain esbuild --splitting', { splitting: true }],
]) {
  const r = await bundle(extra);
  if (!r.ok) {
    const url = r.errors.some((t) => t.includes('"url"'))
      ? ` (web-llm ${webllmVersion} calls the Node module url; 0.2.84 and later do not, and package.json asks for ^0.2.89)`
      : '';
    fail(`${label} failed with web-llm ${webllmVersion}: ${r.errors.join(' | ')}${url}`);
    continue;
  }
  pass(`${label} passes with web-llm ${webllmVersion}; ${r.files.length} file(s)`);
  checkInputs(label, r.inputs);
}

// 2. vite build, no configuration file.
try {
  const out = await viteBuild({
    root: APP,
    configFile: false,
    logLevel: 'silent',
    build: { write: false, chunkSizeWarningLimit: Number.POSITIVE_INFINITY },
  });
  const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => o.output);
  // The module ids of each chunk are absolute paths, so they give the inputs
  // relative to the repository root.
  const sources = chunks
    .filter((c) => c.type === 'chunk')
    .flatMap((c) => c.moduleIds ?? [])
    .map((id) => relative(ROOT, id));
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
