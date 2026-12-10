#!/usr/bin/env node
/**
 * RUN A BUNDLED BROWSER APPLICATION IN GOOGLE CHROME AND RECORD ITS CONSOLE.
 *
 * A manual check, not a gate: the page downloads a WebLLM model (198 MB for
 * SmolLM2-360M) and wants WebGPU. Run it under the e2e lease:
 *
 *   bash scripts/e2e-lease.sh with <holder> -- \
 *     node scripts/measure/bundle-page.mjs --dir <bundle dir> --profile <empty dir> [--out <file.json>]
 *   bash scripts/e2e-lease.sh with <holder> -- \
 *     node scripts/measure/bundle-page.mjs --url http://localhost:5173/ --profile <empty dir>
 *
 * `--dir` serves that directory on E2E_PORT (default 3334) and opens its
 * index.html. `--url` opens a page that another server serves, for example the
 * Vite dev server. The page is `examples/bundlers/webllm`, bundled: it writes
 * its state to `document.body.dataset.state` ('router', then 'answered' or
 * 'error') and the answer to `#out`.
 *
 * Exit 0 only when the page answered and the console held no error and the
 * page threw nothing. Every console line, page error and HTTP status of 400 or
 * more is printed with its time and written to `--out`.
 *
 * The browser is the installed Google Chrome (`channel: 'chrome'`), headless,
 * in a persistent profile, so the model is in the Cache API of that profile
 * after the run. Pass an empty directory to see the download.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    url: { type: 'string' },
    profile: { type: 'string' },
    out: { type: 'string' },
    'timeout-s': { type: 'string', default: '900' },
  },
});
if (values.profile === undefined || (values.dir === undefined) === (values.url === undefined)) {
  console.error('usage: bundle-page.mjs (--dir <dir> | --url <url>) --profile <dir> [--out <file>] [--timeout-s <n>]');
  process.exit(2);
}

const PORT = Number(process.env.E2E_PORT || 3334);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const lines = [];
const log = (line) => {
  lines.push(line);
  console.log(line);
};

let server;
if (values.dir !== undefined) {
  const root = normalize(values.dir);
  server = createServer(async (rq, rs) => {
    const path = new URL(rq.url ?? '/', 'http://x').pathname;
    const file = normalize(join(root, path === '/' ? 'index.html' : path));
    if (!file.startsWith(root)) {
      rs.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      log(`[${at()} server] 404 ${path}`);
      rs.writeHead(404).end('not found');
    }
  }).listen(PORT);
}
const pageUrl = values.url ?? `http://localhost:${PORT}/`;

const context = await chromium.launchPersistentContext(values.profile, { channel: 'chrome', headless: true });
let errors = 0;
let result = { state: 'not-run', text: null };
try {
  const page = context.pages()[0] ?? (await context.newPage());
  page.on('console', (m) => {
    if (m.type() === 'error') errors += 1;
    log(`[${at()} console.${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    errors += 1;
    log(`[${at()} pageerror] ${e.stack ?? e}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) log(`[${at()} http] ${r.status()} ${r.url()}`);
  });
  await page.goto(pageUrl);
  try {
    await page.waitForFunction(() => ['answered', 'error'].includes(document.body.dataset.state ?? ''), null, {
      timeout: Number(values['timeout-s']) * 1000,
      polling: 500,
    });
  } catch (e) {
    log(`[${at()} runner] no answer: ${e}`);
  }
  result = await page.evaluate(() => ({
    state: document.body.dataset.state ?? 'none',
    text: document.getElementById('out')?.textContent ?? null,
    userAgent: navigator.userAgent,
  }));
} finally {
  await context.close();
  server?.close();
}

const summary = { ...result, url: pageUrl, seconds: (Date.now() - t0) / 1000, consoleErrors: errors };
console.log(JSON.stringify(summary));
if (values.out !== undefined) await writeFile(values.out, JSON.stringify({ ...summary, lines }, null, 2));
process.exit(result.state === 'answered' && errors === 0 ? 0 : 1);
