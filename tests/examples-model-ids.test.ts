import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADAPTERS } from './helpers/local-engines';

/**
 * Every model id that an example or a document names must be in a catalog.
 *
 * The type check of `examples/` cannot see a wrong id: `pin` and the keys of
 * `quality` are plain strings. This test reads the files as text. Three
 * checks run.
 *
 * Check 1, the id rule. A string literal is read as a model id in two cases:
 *
 * - It starts with the id of an adapter in `ADAPTERS` and a slash. This is
 *   the prefix rule. It finds an id in any place of the text.
 * - It has the shape `<word>/<rest>` and it stands at a place where the code
 *   uses a model id. This is the usage rule. It has four places. The first
 *   is the value of `pin:`. The second is a quoted key with a number as its
 *   value, which is a key of a `quality` map. The third is one side of a
 *   comparison with `.id`. The fourth is the argument of `modelId(` or
 *   `modelIdOrThrow(`. The usage rule does not look at the prefix, so an id
 *   with a misspelled provider name fails.
 *
 * Neither rule reads an import path, a URL or a media type as an id. An
 * import path such as `'local-first-ai/registry'` does not start with an adapter
 * id and does not stand at a usage place. The same is true of a media type
 * such as `'application/json'`. A URL starts with a scheme or a slash, so it
 * does not have the shape `<word>/<rest>`.
 *
 * Check 2, the scope. The examples, `README.md` and `docs/REFERENCE.md` are
 * read in full. For
 * `docs/DEPLOYMENT.md`, `docs/DESIGN.md`, `docs/LADDER.md` and
 * `CHANGELOG.md`, only the fenced code blocks are read. Their prose names
 * file paths in backticks, and the prefix rule can read such a path as an id.
 *
 * Check 3, the pin rule. A pinned id in an example must belong to a provider
 * that the same file configures. A cloud id needs the provider name as a key
 * of the file (`anthropic: ...`, or the shorthand `anthropic,`). A local id
 * needs the key `local` with a value that is not `false`. The rule reads a
 * commented pin too. It does not read the engines inside an object form of
 * `local`. `docs/REFERENCE.md` is outside this rule: its pin snippet passes
 * `providers` as a variable.
 */
const ROOT = join(import.meta.dir, '..');
const EXAMPLES = join(ROOT, 'examples');
const FENCED_DOCS = ['docs/DEPLOYMENT.md', 'docs/DESIGN.md', 'docs/LADDER.md', 'CHANGELOG.md'] as const;

const providers = ADAPTERS.map((a) => a.id);
const known = new Set<string>(ADAPTERS.flatMap((a) => a.catalog.map((e) => e.id)));
const localProviders = new Set<string>(ADAPTERS.filter((a) => a.kind !== 'cloud').map((a) => a.id));

/** One quote character of any style. */
const Q = '[\'"`]';
/** The rest of an id. It holds no `$`, so a template that builds an id at run time is not read as an id. */
const REST = '[^\'"`\\s$]+';
/** `<word>/<rest>`: a word that starts with a letter, a slash, the rest. */
const SHAPE = `[A-Za-z][\\w.-]*/${REST}`;

/** The prefix rule: a quote, an adapter id, a slash, the rest of the id, the same quote. */
const ID_LITERAL = new RegExp(`(['"\`])((?:${providers.join('|')})/${REST})\\1`, 'g');

/** The usage rule: one pattern for each place where the code uses a model id. Group 1 is the literal. */
const PIN_SITE = new RegExp(`\\bpin\\s*:\\s*${Q}(${SHAPE})${Q}`, 'g');
const USAGE_SITES: readonly RegExp[] = [
  PIN_SITE,
  new RegExp(`${Q}(${SHAPE})${Q}\\s*:\\s*-?[\\d.]`, 'g'),
  new RegExp(`\\.id\\s*[!=]==?\\s*${Q}(${SHAPE})${Q}`, 'g'),
  new RegExp(`${Q}(${SHAPE})${Q}\\s*[!=]==?\\s*[\\w.()]*\\.id\\b`, 'g'),
  new RegExp(`\\bmodelId(?:OrThrow)?\\(\\s*${Q}(${SHAPE})${Q}`, 'g'),
];

const group = (text: string, pattern: RegExp, index: number): readonly string[] =>
  [...text.matchAll(pattern)].flatMap((m) => m[index] ?? []);

const prefixIdsIn = (text: string): readonly string[] => group(text, ID_LITERAL, 2);
const usageIdsIn = (text: string): readonly string[] => USAGE_SITES.flatMap((p) => group(text, p, 1));
const pinsIn = (text: string): readonly string[] => group(text, PIN_SITE, 1);

/** Every literal that one of the two rules reads as a model id, each one once. */
const idsIn = (text: string): readonly string[] => [...new Set([...prefixIdsIn(text), ...usageIdsIn(text)])];

/** The text of each fenced code block of a Markdown document. */
const fencedBlocks = (markdown: string): readonly string[] => group(markdown, /^```[^\n]*\n([\s\S]*?)^```/gm, 1);

/** Says whether the text of a file configures the provider that serves `id`. See check 3 above. */
const configuresProviderOf = (text: string, id: string): boolean => {
  const provider = id.slice(0, id.indexOf('/'));
  const key = localProviders.has(provider) ? 'local' : provider;
  // The key as a property name or a shorthand, not as part of a string, a path or a member access.
  const asKey = new RegExp(`(?<![\\w'"\`/.-])${key}\\s*(?::(?!\\s*false\\b)|,|\\})`);
  return asKey.test(text);
};

/** Paths of the example sources, relative to `examples/`, subdirectories included. */
const exampleFiles = (): readonly string[] =>
  readdirSync(EXAMPLES, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|tsx|svelte)$/.test(f));

const exampleSources = (): ReadonlyMap<string, string> =>
  new Map<string, string>(
    exampleFiles().map((f): [string, string] => [`examples/${f}`, readFileSync(join(EXAMPLES, f), 'utf8')]),
  );

const fencedOf = (file: string): readonly string[] => fencedBlocks(readFileSync(join(ROOT, file), 'utf8'));

/** The text that check 1 reads, by file. */
const sources = (): ReadonlyMap<string, string> =>
  new Map<string, string>([
    ...exampleSources(),
    ['README.md', readFileSync(join(ROOT, 'README.md'), 'utf8')],
    ['docs/REFERENCE.md', readFileSync(join(ROOT, 'docs/REFERENCE.md'), 'utf8')],
    ...FENCED_DOCS.map((file): [string, string] => [file, fencedOf(file).join('\n')]),
  ]);

describe('model ids in the examples and the documents', () => {
  it('the prefix rule finds the id literal of each quote style, and no import path', () => {
    expect(prefixIdsIn(`pin: 'anthropic/claude-x', "webllm/Some-Model-MLC" \`openai/gpt-x\``)).toEqual([
      'anthropic/claude-x',
      'webllm/Some-Model-MLC',
      'openai/gpt-x',
    ]);
    expect(idsIn(`import { x } from 'local-first-ai/registry'; fetch('/api/anthropic-proxy')`)).toEqual([]);
    // An id built at run time, written in two parts so that this file holds no placeholder.
    expect(idsIn(['modelIdOrThrow(`webllm/$', '{suffix}`)'].join(''))).toEqual([]);
  });

  it('the usage rule finds an id with a misspelled provider name at each usage place', () => {
    expect(usageIdsIn(`createRouter({ providers, pin: 'antropic/claude-x' })`)).toEqual(['antropic/claude-x']);
    expect(usageIdsIn(`quality: { 'opnai/gpt-x': 0.65, "webllm/Some-Model-MLC": .5 }`)).toEqual([
      'opnai/gpt-x',
      'webllm/Some-Model-MLC',
    ]);
    expect(usageIdsIn(`if (current.id === 'gogle/gemini-x') show()`)).toEqual(['gogle/gemini-x']);
    expect(usageIdsIn(`if ('gogle/gemini-x' !== control.current.get().id) show()`)).toEqual(['gogle/gemini-x']);
    expect(usageIdsIn(`modelIdOrThrow('weblm/Some-Model-MLC')`)).toEqual(['weblm/Some-Model-MLC']);
  });

  it('the usage rule reads no import path, URL, media type or header as an id', () => {
    const notIds = [
      `import { x } from 'local-first-ai/registry';`,
      `import { y } from '@ai-sdk/openai';`,
      `fetch('https://api.anthropic.com/v1/messages')`,
      `{ baseURL: '/api/anthropic-proxy' }`,
      `{ 'content-type': 'application/json' }`,
      `headers: { accept: 'text/event-stream' }`,
      `// app/api/chat/route.ts`,
    ].join('\n');
    expect(usageIdsIn(notIds)).toEqual([]);
  });

  it('reads the fenced code blocks of a document, and not its prose', () => {
    const markdown = ['Prose with `docs/LADDER.md`.', '```ts', `pin: 'anthropic/a'`, '```', 'More.', '```', 'x', '```'];
    expect(fencedBlocks(markdown.join('\n'))).toEqual([`pin: 'anthropic/a'\n`, 'x\n']);
  });

  it('the pin rule knows the configured providers of a file', () => {
    expect(configuresProviderOf(`providers: { anthropic: env.KEY }`, 'anthropic/a')).toBe(true);
    expect(configuresProviderOf(`providers: { anthropic, openai: key }`, 'anthropic/a')).toBe(true);
    expect(configuresProviderOf(`providers: { openai: key }, pin: 'anthropic/a'`, 'anthropic/a')).toBe(false);
    expect(configuresProviderOf(`import { createAnthropic } from '@ai-sdk/anthropic';`, 'anthropic/a')).toBe(false);
    expect(configuresProviderOf(`providers: { local: true }`, 'webllm/a')).toBe(true);
    expect(configuresProviderOf(`providers: { local }`, 'transformers-js/a')).toBe(true);
    expect(configuresProviderOf(`providers: { openai: key, local: false }`, 'webllm/a')).toBe(false);
    expect(configuresProviderOf(`providers: { openai: key }`, 'prompt-api/text')).toBe(false);
  });

  it('reads the examples, the quickstart included, and each document', () => {
    expect(exampleFiles()).toContain('quickstart.ts');
    expect(exampleFiles().length).toBeGreaterThan(10);
    // A document with no fenced block means that the reader of the blocks is broken.
    for (const file of FENCED_DOCS) expect({ file, blocks: fencedOf(file).length > 0 }).toEqual({ file, blocks: true });
  });

  it('every id is in a catalog', () => {
    const unknown: string[] = [];
    let found = 0;
    let atUsagePlace = 0;
    for (const [file, text] of sources()) {
      atUsagePlace += usageIdsIn(text).length;
      for (const id of idsIn(text)) {
        found += 1;
        if (!known.has(id)) unknown.push(`${file}: ${id}`);
      }
    }
    // A scan that finds no id at all proves nothing.
    expect(found).toBeGreaterThan(0);
    expect(atUsagePlace).toBeGreaterThan(0);
    expect(unknown).toEqual([]);
  });

  it('a pinned id in an example belongs to a provider that the example configures', () => {
    const wrong: string[] = [];
    let pins = 0;
    for (const [file, text] of exampleSources()) {
      for (const id of pinsIn(text)) {
        pins += 1;
        if (!configuresProviderOf(text, id)) wrong.push(`${file}: ${id}`);
      }
    }
    expect(pins).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  });
});
