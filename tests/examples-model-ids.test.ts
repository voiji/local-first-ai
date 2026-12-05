import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADAPTERS } from '../src/adapters';

/**
 * Every model id that an example or the README names must be in a catalog.
 *
 * A model id is a quoted string of the form `<provider>/<rest>`, where
 * `<provider>` is the id of an adapter in `ADAPTERS`. The type check of
 * `examples/` cannot see a wrong id: `pin` and the keys of `quality` are
 * plain strings. This test reads the files as text.
 *
 * The provider names and the known ids both come from `ADAPTERS`. So an
 * import path such as `'ai-router/registry'` or a URL is not a model id here.
 */
const ROOT = join(import.meta.dir, '..');
const EXAMPLES = join(ROOT, 'examples');

const providers = ADAPTERS.map((a) => a.id);
const known = new Set<string>(ADAPTERS.flatMap((a) => a.catalog.map((e) => e.id)));

/**
 * A quote, a provider name, a slash, the rest of the id, the same quote. The
 * rest holds no `$`, so a template that builds an id at run time is not read
 * as an id.
 */
const ID_LITERAL = new RegExp(`(['"\`])((?:${providers.join('|')})/[^'"\`\\s$]+)\\1`, 'g');

const idsIn = (text: string): readonly string[] => [...text.matchAll(ID_LITERAL)].flatMap((m) => m[2] ?? []);

/** Paths of the example sources, relative to `examples/`, subdirectories included. */
const exampleFiles = (): readonly string[] =>
  readdirSync(EXAMPLES, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|tsx|svelte)$/.test(f));

const sources = (): ReadonlyMap<string, string> =>
  new Map<string, string>([
    ...exampleFiles().map((f): [string, string] => [`examples/${f}`, readFileSync(join(EXAMPLES, f), 'utf8')]),
    ['README.md', readFileSync(join(ROOT, 'README.md'), 'utf8')],
  ]);

describe('model ids in the examples and the README', () => {
  it('finds the id literal of each quote style, and no import path', () => {
    expect(idsIn(`pin: 'anthropic/claude-x', "webllm/Some-Model-MLC" \`openai/gpt-x\``)).toEqual([
      'anthropic/claude-x',
      'webllm/Some-Model-MLC',
      'openai/gpt-x',
    ]);
    expect(idsIn(`import { x } from 'ai-router/registry'; fetch('/api/anthropic-proxy')`)).toEqual([]);
    // An id built at run time, written in two parts so that this file holds no placeholder.
    expect(idsIn(['modelIdOrThrow(`webllm/$', '{suffix}`)'].join(''))).toEqual([]);
  });

  it('reads the examples, the quickstart included', () => {
    expect(exampleFiles()).toContain('quickstart.ts');
    expect(exampleFiles().length).toBeGreaterThan(10);
  });

  it('every id is in a catalog', () => {
    const unknown: string[] = [];
    let found = 0;
    for (const [file, text] of sources()) {
      for (const id of idsIn(text)) {
        found += 1;
        if (!known.has(id)) unknown.push(`${file}: ${id}`);
      }
    }
    // A scan that finds no id at all proves nothing.
    expect(found).toBeGreaterThan(0);
    expect(unknown).toEqual([]);
  });
});
