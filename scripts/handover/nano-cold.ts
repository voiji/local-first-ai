/**
 * What makes the first call of Gemini Nano slow after Chrome starts. No router,
 * no cloud: the page talks to `LanguageModel` directly and times each step.
 * `docs/lanes/nano-warm.md` holds the runs.
 *
 *   E2E_PORT=<port> NANO_COLD_PROFILE_FROM=<profile that holds Nano> NANO_COLD_DIR=<new dir> \
 *     bash scripts/e2e-lease.sh with nano-cold -- bun scripts/handover/nano-cold.ts <variant>
 *
 * Each run clones the profile (`cp -c`) and starts a new Chrome, so each run
 * starts cold. Variants:
 *   steps        create, prompt, a second create and prompt, destroy both, then
 *                create and prompt after 0 s, 15 s and 75 s of idle.
 *   create-only  create, destroy at once, then create and prompt: does a create
 *                with no prompt warm the model?
 *   hold         create and keep the session open, with no prompt. After 75 s
 *                and 150 s of idle, create a second session and prompt it: does
 *                an open session keep the model loaded?
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { chromium } from '@playwright/test';
import * as v from 'valibot';

const variant = process.argv[2];
if (variant !== 'steps' && variant !== 'create-only' && variant !== 'hold') {
  throw new Error('usage: nano-cold.ts <steps|create-only|hold>');
}
const PORT = Number(process.env.E2E_PORT);
if (!Number.isInteger(PORT) || PORT <= 0) throw new Error('E2E_PORT is required');
const FROM = process.env.NANO_COLD_PROFILE_FROM ?? '';
const DIR = process.env.NANO_COLD_DIR ?? '';
if (FROM === '' || !existsSync(FROM)) throw new Error('NANO_COLD_PROFILE_FROM must name a profile');
if (DIR === '' || existsSync(DIR)) throw new Error('NANO_COLD_DIR must name a directory that does not exist');

/** As in `scripts/handover/run.ts`: Playwright's switches without the ones that block Nano. */
function chromeSwitches(): { ignoreDefaultArgs: string[]; args: string[] } {
  const pkg = createRequire(import.meta.url).resolve('playwright-core/package.json');
  const mod = v.parse(
    v.object({ chromiumSwitches: v.function() }),
    createRequire(import.meta.url)(join(dirname(pkg), 'lib/server/chromium/chromiumSwitches.js')),
  );
  const switches = v.parse(v.array(v.string()), mod.chromiumSwitches(false, 'chrome', false));
  const disable = switches.find((s) => s.startsWith('--disable-features='));
  if (disable === undefined) throw new Error('Playwright passes no --disable-features');
  const features = disable
    .slice('--disable-features='.length)
    .split(',')
    .filter((f) => f !== 'OptimizationHints');
  return {
    ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking', disable],
    args: [`--disable-features=${features.join(',')}`],
  };
}

const r = spawnSync('cp', ['-c', '-R', FROM, DIR], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('cp -c failed');
for (const f of readdirSync(DIR)) if (f.startsWith('Singleton')) rmSync(join(DIR, f), { force: true });

const server = Bun.serve({
  port: PORT,
  fetch: () => new Response('<!DOCTYPE html><title>nano-cold</title>', { headers: { 'content-type': 'text/html' } }),
});
const { ignoreDefaultArgs, args } = chromeSwitches();
const context = await chromium.launchPersistentContext(DIR, {
  channel: 'chrome',
  headless: true,
  ignoreDefaultArgs,
  args,
});
try {
  const page = context.pages()[0] ?? (await context.newPage());
  page.on('console', (m) => console.log(`page ${m.type()}: ${m.text()}`));
  await page.goto(`http://localhost:${PORT}/`);
  const steps = await page.evaluate(async (which) => {
    interface Session {
      prompt(text: string): Promise<string>;
      destroy(): void;
    }
    /** No options: the router asks and creates with none either. */
    interface NoOptions {
      readonly expectedOutputs?: never;
    }
    interface LanguageModelApi {
      availability(options: NoOptions): Promise<string>;
      create(options: NoOptions): Promise<Session>;
    }
    const out: { step: string; ms: number; note?: string }[] = [];
    const lm: LanguageModelApi = Object.getOwnPropertyDescriptor(globalThis, 'LanguageModel')?.value;
    const timed = async <T>(step: string, f: () => Promise<T>, note?: (x: T) => string): Promise<T> => {
      console.log(`start ${step}`);
      const t = performance.now();
      const x = await f();
      const ms = Math.round(performance.now() - t);
      out.push({ step, ms, ...(note !== undefined && { note: note(x) }) });
      console.log(`${ms} ms ${step}`);
      return x;
    };
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
    await timed('availability', () => lm.availability({}), String);
    if (which === 'hold') {
      const held = await timed('create, held open', () => lm.create({}));
      for (const idle of [75_000, 75_000]) {
        await sleep(idle);
        const s = await timed(`create after ${idle / 1000} s more idle, one held open`, () => lm.create({}));
        await timed(
          'prompt on it',
          () => s.prompt('Say hi.'),
          (t: string) => t.slice(0, 40),
        );
        s.destroy();
      }
      held.destroy();
      return out;
    }
    if (which === 'create-only') {
      const s0 = await timed('create 1', () => lm.create({}));
      s0.destroy();
      const s1 = await timed('create 2', () => lm.create({}));
      await timed(
        'prompt on create 2',
        () => s1.prompt('Say hi.'),
        (t: string) => t.slice(0, 40),
      );
      s1.destroy();
      return out;
    }
    const s1 = await timed('create 1', () => lm.create({}));
    await timed(
      'prompt 1 on create 1',
      () => s1.prompt('Say hi.'),
      (t: string) => t.slice(0, 40),
    );
    await timed(
      'prompt 2 on create 1',
      () => s1.prompt('Say bye.'),
      (t: string) => t.slice(0, 40),
    );
    const s2 = await timed('create 2', () => lm.create({}));
    await timed(
      'prompt on create 2',
      () => s2.prompt('Say hi.'),
      (t: string) => t.slice(0, 40),
    );
    s1.destroy();
    s2.destroy();
    for (const idle of [0, 15_000, 75_000]) {
      await sleep(idle);
      const s = await timed(`create after ${idle / 1000} s idle, none open`, () => lm.create({}));
      await timed(
        `prompt after ${idle / 1000} s idle`,
        () => s.prompt('Say hi.'),
        (t: string) => t.slice(0, 40),
      );
      s.destroy();
    }
    return out;
  }, variant);
  console.log(JSON.stringify({ variant, chrome: context.browser()?.version() ?? null, steps }));
  for (const s of steps) console.log(`${String(s.ms).padStart(7)} ms  ${s.step}${s.note ? `  (${s.note})` : ''}`);
} finally {
  await context.close();
  server.stop(true);
}
