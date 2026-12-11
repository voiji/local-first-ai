import { describe, expect, it } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempDir } from './helpers/temp-dir';

const SCRIPT = join(import.meta.dir, '..', 'scripts', 'check-engine-reach.mjs');

/** A child process per test. The limit is wide for a loaded machine, as in tests/no-cast.test.ts. */
const SUBPROCESS_LIMIT_MS = 60_000;

/** The module-level values the script wants defined once, as esbuild writes them. */
const ONE_INSTANCE = [
  'PAGE_LOADED_MODELS',
  'loadWatchers',
  'engineQueues',
  'opaqueRuns',
  'callPhases',
  'holdWaiters',
  'engineCalls',
  'LocalEnginePackageError',
  'LocalEngineRuntimeError',
];
const STATE = ONE_INSTANCE.map((name) => `var ${name} = {};`).join('\n');

/** Every key the script requires: the three core entries and the three engine entries. */
const EXPORTS = {
  '.': { types: './dist/index.d.ts', import: './dist/index.js' },
  './registry': { types: './dist/registry/index.d.ts', import: './dist/registry/index.js' },
  './svelte': { types: './dist/svelte/index.d.ts', import: './dist/svelte/index.js' },
  './webllm': { types: './dist/webllm/index.d.ts', import: './dist/webllm/index.js' },
  './transformers-js': { types: './dist/transformers-js/index.d.ts', import: './dist/transformers-js/index.js' },
  './prompt-api': { types: './dist/prompt-api/index.d.ts', import: './dist/prompt-api/index.js' },
};

/**
 * A built package in a temp directory: the core entry, a chunk it imports, the
 * other two core entries, the three engine entries, and one file with the
 * shared state. `files` replaces or adds files.
 */
function fixture(files: Record<string, string> = {}, exports: unknown = EXPORTS): string {
  const root = tempDir('engine-reach-');
  const all: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'local-first-ai', exports }),
    'dist/index.js': "import { a } from './chunk.js';\nexport { a };\n",
    'dist/index.d.ts': 'export declare const a: number;\n',
    'dist/chunk.js': "import './state.js';\nexport const a = 1;\n",
    'dist/state.js': `${STATE}\n`,
    'dist/registry/index.js': "export { a as r } from '../chunk.js';\n",
    'dist/registry/index.d.ts': 'export declare const r: number;\n',
    'dist/svelte/index.js': 'export const s = 1;\n',
    'dist/svelte/index.d.ts': 'export declare const s: number;\n',
    'dist/webllm/index.js':
      "import '../state.js';\nexport const w = () => [import('@browser-ai/web-llm'), import('@mlc-ai/web-llm')];\n",
    'dist/webllm/index.d.ts': 'export declare const w: () => unknown;\n',
    'dist/transformers-js/index.js': "export const t = () => import('@browser-ai/transformers-js');\n",
    'dist/transformers-js/index.d.ts': 'export declare const t: () => unknown;\n',
    'dist/prompt-api/index.js': "export const p = () => import('@browser-ai/core');\n",
    'dist/prompt-api/index.d.ts': 'export declare const p: () => unknown;\n',
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

async function run(root: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(['node', SCRIPT, root], { stdout: 'pipe', stderr: 'pipe' });
  const exitCode = await proc.exited;
  return { exitCode, stdout: await new Response(proc.stdout).text(), stderr: await new Response(proc.stderr).text() };
}

describe('check-engine-reach', () => {
  it(
    'fails when the core entry reaches an engine through a chunk, and names the chunk',
    async () => {
      const r = await run(
        fixture({ 'dist/chunk.js': "import './state.js';\nexport const a = () => import('@mlc-ai/web-llm');\n" }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('FAIL . reaches @mlc-ai/web-llm in dist/chunk.js');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'passes when the same import lives in the engine entry',
    async () => {
      const r = await run(fixture());
      expect(r.stderr).toBe('');
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toContain('./webllm: ');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails when an engine entry does not reach its own packages (the positive control)',
    async () => {
      const r = await run(
        fixture({
          'dist/webllm/index.js': "import '../state.js';\nexport const w = () => import('@browser-ai/web-llm');\n",
        }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('./webllm does not reach its own package @mlc-ai/web-llm');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'does not read an import line in a doc comment of a .d.ts',
    async () => {
      const r = await run(
        fixture({
          'dist/index.d.ts': "/** import { webllm } from '@browser-ai/web-llm' */\nexport declare const a: number;\n",
        }),
      );
      expect(r.exitCode).toBe(0);
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails when a type file of the core reaches an engine package',
    async () => {
      const r = await run(
        fixture({ 'dist/index.d.ts': "import type { X } from '@browser-ai/core';\nexport declare const a: X;\n" }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('. (types) reaches @browser-ai/core');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails when a shared value is defined in two files, or in none',
    async () => {
      const twice = await run(
        fixture({
          'dist/webllm/index.js': `${STATE}\nexport const w = () => [import('@browser-ai/web-llm'), import('@mlc-ai/web-llm')];\n`,
        }),
      );
      expect(twice.exitCode).toBe(1);
      expect(twice.stderr).toContain('PAGE_LOADED_MODELS is defined in 2 JS files');

      const none = await run(fixture({ 'dist/state.js': 'export {};\n' }));
      expect(none.exitCode).toBe(1);
      expect(none.stderr).toContain('engineCalls is defined in 0 JS files');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'counts a name that esbuild numbered for a collision as a definition',
    async () => {
      const r = await run(
        fixture({ 'dist/chunk.js': "import './state.js';\nvar engineQueues2 = {};\nexport const a = 1;\n" }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('engineQueues is defined in 2 JS files');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails when a walked file is missing, and when no export is read',
    async () => {
      const missing = await run(fixture({ 'dist/index.js': "export * from './gone.js';\n" }));
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain('the walked file dist/gone.js is missing');

      const empty = await run(fixture({}, {}));
      expect(empty.exitCode).toBe(1);
      expect(empty.stderr).toContain('no export was read');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'follows an local-first-ai/* specifier through the exports: a core chunk that imports an engine entry fails',
    async () => {
      const r = await run(
        fixture({ 'dist/chunk.js': "import './state.js';\nexport const a = () => import('local-first-ai/webllm');\n" }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('FAIL . reaches @browser-ai/web-llm in dist/webllm/index.js');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'does not follow a self-reference that is only the text of a message',
    async () => {
      const r = await run(
        fixture({
          'dist/chunk.js':
            "import './state.js';\nexport const a = \"import { webllm } from 'local-first-ai/webllm'; then providers: { local: [webllm] }\";\n",
        }),
      );
      expect(r.stderr).toBe('');
      expect(r.exitCode).toBe(0);
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails on a self-reference to a subpath that the exports do not name',
    async () => {
      const r = await run(
        fixture({ 'dist/chunk.js': "import './state.js';\nexport const a = () => import('local-first-ai/gone');\n" }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(
        "local-first-ai/gone in dist/chunk.js names the subpath './gone', which the exports do not name",
      );
    },
    SUBPROCESS_LIMIT_MS,
  );

  for (const [form, line] of [
    ['a minified import with no space', 'import"@mlc-ai/web-llm";\nexport const a = 1;\n'],
    ['a template literal in import()', 'export const a = () => import(`@mlc-ai/web-llm`);\n'],
    ['require()', "export const a = () => require('@mlc-ai/web-llm');\n"],
    [
      '__require(), the form esbuild writes for require() in ESM output',
      'export const a = () => __require("@mlc-ai/web-llm");\n',
    ],
    ['a minified export from', 'export*from"@mlc-ai/web-llm";\nexport const a = 1;\n'],
  ] as const) {
    it(
      `matches ${form}`,
      async () => {
        const r = await run(fixture({ 'dist/chunk.js': `import './state.js';\n${line}` }));
        expect(r.exitCode).toBe(1);
        expect(r.stderr).toContain('FAIL . reaches @mlc-ai/web-llm in dist/chunk.js');
      },
      SUBPROCESS_LIMIT_MS,
    );
  }

  it(
    'fails on an import() whose specifier it cannot read, and names the file',
    async () => {
      const r = await run(
        fixture({ 'dist/chunk.js': `import './state.js';\nexport const a = (n) => import(\`@mlc-ai/\${n}\`);\n` }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('dist/chunk.js has an import whose specifier is not a literal');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails on a file it cannot parse',
    async () => {
      const r = await run(fixture({ 'dist/chunk.js': "import './state.js';\nexport const a = (;\n" }));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('dist/chunk.js does not parse');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'reads an export in the short string form',
    async () => {
      const r = await run(
        fixture(
          { 'dist/registry/index.js': "export const r = () => import('@browser-ai/core');\n" },
          { ...EXPORTS, './registry': './dist/registry/index.js' },
        ),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('FAIL ./registry reaches @browser-ai/core in dist/registry/index.js');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails when a core or engine key is absent from the exports',
    async () => {
      const { './svelte': _svelte, ...noSvelte } = EXPORTS;
      const core = await run(fixture({}, noSvelte));
      expect(core.exitCode).toBe(1);
      expect(core.stderr).toContain('FAIL ./svelte is not in the exports of package.json');

      const { './prompt-api': _promptApi, ...noPromptApi } = EXPORTS;
      const engine = await run(fixture({}, noPromptApi));
      expect(engine.exitCode).toBe(1);
      expect(engine.stderr).toContain('FAIL ./prompt-api is not in the exports of package.json');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'fails when a core or engine key has no JS target it can read',
    async () => {
      const r = await run(fixture({}, { ...EXPORTS, './svelte': { types: './dist/svelte/index.d.ts' } }));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('FAIL ./svelte has no JS target');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'does not count the text of a message as an engine entry reaching its own package',
    async () => {
      const r = await run(
        fixture({
          'dist/prompt-api/index.js': 'export const p = "install it: import { x } from \'@browser-ai/core\'";\n',
        }),
      );
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('./prompt-api does not reach its own package @browser-ai/core');
    },
    SUBPROCESS_LIMIT_MS,
  );
});
