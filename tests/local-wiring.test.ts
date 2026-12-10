import { describe, expect, it } from 'bun:test';
import type { LocalEngineId } from '../src/adapters/types';
import type { AvailabilitySnapshot } from '../src/availability';
import { resolveConfig } from '../src/config';
import { InvalidConfigError, InvalidProviderConfigError } from '../src/errors';
import { createRouter } from '../src/index';
import { ALL_LOCAL, promptApi, transformersJs, webllm } from './helpers/local-engines';

/**
 * The router refuses a wrong engine setup with one throw at construction
 * (docs/ENGINES.md, section 5). Each case below is a local intent that the
 * engines the application passed cannot meet.
 */

const fakeWorker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;

const snapshot = (probed?: readonly LocalEngineId[]): AvailabilitySnapshot => ({
  device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000 },
  cachedModels: new Set(),
  ...(probed !== undefined && { probedEngines: new Set(probed) }),
});

/** The error `fn` throws, so a test can read its path and message. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('the call did not throw');
}

describe('providers.local takes the engines, and nothing else', () => {
  const OLD_SHAPES: ReadonlyArray<readonly [string, unknown]> = [
    ['true', true],
    ['false', false],
    ['an object of flags', { webllm: true }],
    ['a list of strings', ['webllm']],
    ['a list with an undefined entry (a misspelled import)', [webllm, undefined]],
    ['a list with an object that is not an engine', [{ id: 'webllm' }]],
  ];

  for (const [name, local] of OLD_SHAPES) {
    it(`refuses ${name} with InvalidProviderConfigError, at resolveConfig and at createRouter`, () => {
      const config: unknown = { providers: { anthropic: 'sk-test', local } };
      expect(() => resolveConfig(config)).toThrow(InvalidProviderConfigError);
      // `createRouter` takes a typed Config. JavaScript reaches it with any value:
      // `Object.assign` with an `unknown` source keeps the type of its target.
      expect(() => createRouter(Object.assign({ providers: {} }, config))).toThrow(InvalidProviderConfigError);
    });
  }

  // The shape test reads the id and the catalog rows, not only the methods.
  const NEAR_ENGINES: ReadonlyArray<readonly [string, unknown]> = [
    ['an engine object with an id that is no local engine', { ...webllm, id: 'mlc' }],
    ['an engine object whose catalog rows have no id', { ...webllm, catalog: [{}] }],
  ];

  for (const [name, engine] of NEAR_ENGINES) {
    it(`refuses ${name} with InvalidProviderConfigError`, () => {
      const err = thrown(() => resolveConfig({ providers: { local: [engine] } }));
      expect(err).toBeInstanceOf(InvalidProviderConfigError);
      expect(err instanceof Error ? err.message : '').toContain("import { webllm } from 'local-first-ai/webllm'");
    });
  }

  it('the refusal names the path and the subpath import', () => {
    const err = thrown(() => resolveConfig({ providers: { local: true } }));
    expect(err).toBeInstanceOf(InvalidProviderConfigError);
    expect(err instanceof Error ? err.message : '').toContain('providers.local');
    expect(err instanceof Error ? err.message : '').toContain("import { webllm } from 'local-first-ai/webllm'");
  });

  it('accepts the same engine twice, and holds it once', () => {
    const resolved = resolveConfig({ providers: { local: [webllm, webllm] } });
    expect([...resolved.localEngines.keys()]).toEqual(['webllm']);
    expect(resolved.localEngines.get('webllm')).toBe(webllm);
    expect(resolved.registry.byProvider.get('webllm')?.length).toBe(webllm.catalog.length);
  });

  // `refresh` calls `isOff()` on each engine. An engine object without it
  // passed the parse and then threw a TypeError at the first refresh.
  it('refuses an engine object without isOff', () => {
    const { isOff: _isOff, ...withoutIsOff } = webllm;
    const err = thrown(() => resolveConfig({ providers: { local: [withoutIsOff] } }));
    expect(err).toBeInstanceOf(InvalidProviderConfigError);
    expect(err instanceof Error ? err.message : '').toContain("'providers.local.0'");
  });

  it('refuses two different engines with one id', () => {
    const second = { ...webllm };
    const err = thrown(() => resolveConfig({ providers: { local: [webllm, second] } }));
    expect(err).toBeInstanceOf(InvalidProviderConfigError);
    expect(err instanceof Error ? err.message : '').toContain('webllm');
  });
});

describe('createRouter refuses a snapshot that did not probe an engine of providers.local', () => {
  it('throws when probedEngines lacks an engine, and names it', () => {
    const err = thrown(() =>
      createRouter({ providers: { local: [webllm, transformersJs] } }, { availability: snapshot(['webllm']) }),
    );
    expect(err).toBeInstanceOf(InvalidProviderConfigError);
    const message = err instanceof Error ? err.message : '';
    expect(message).toContain('transformers-js');
    expect(message).toContain('probeBrowser({ local })');
    expect(message).not.toContain("'webllm'");
  });

  it('throws for an empty probedEngines and one engine passed', () => {
    expect(() => createRouter({ providers: { local: [promptApi] } }, { availability: snapshot([]) })).toThrow(
      InvalidProviderConfigError,
    );
  });

  it('accepts a snapshot that probed every engine, or more', () => {
    expect(() =>
      createRouter({ providers: { local: [webllm] } }, { availability: snapshot(['webllm', 'transformers-js']) }),
    ).not.toThrow();
    expect(() =>
      createRouter(
        { providers: { local: ALL_LOCAL } },
        { availability: snapshot(['webllm', 'transformers-js', 'prompt-api']) },
      ),
    ).not.toThrow();
  });

  it('does not check a snapshot built by hand (no probedEngines)', () => {
    expect(() => createRouter({ providers: { local: ALL_LOCAL } }, { availability: snapshot() })).not.toThrow();
  });

  it('a cloud-only router accepts any probedEngines', () => {
    expect(() => createRouter({ providers: { anthropic: 'sk-test' } }, { availability: snapshot([]) })).not.toThrow();
  });
});

describe('createRouter refuses a Worker for an engine it was not given', () => {
  it('throws when localWorkers names an engine that providers.local does not hold, and names it', () => {
    const err = thrown(() =>
      createRouter({ providers: { local: [webllm] } }, { localWorkers: { 'transformers-js': fakeWorker() } }),
    );
    expect(err).toBeInstanceOf(InvalidConfigError);
    const message = err instanceof Error ? err.message : '';
    expect(message).toContain("invalid config at 'localWorkers'");
    expect(message).toContain('transformers-js');
  });

  it('throws for a Worker on a cloud-only router', () => {
    const run = () => createRouter({ providers: { anthropic: 'sk-test' } }, { localWorkers: { webllm: fakeWorker() } });
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'localWorkers'");
  });

  it('throws for a key that names no engine, from JavaScript', () => {
    const opts: unknown = { localWorkers: { 'transformer-js': fakeWorker() } };
    const run = () => createRouter({ providers: { local: ALL_LOCAL } }, Object.assign({}, opts));
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'localWorkers'");
  });

  it('throws for a Worker given to the Prompt API, which takes none, from JavaScript', () => {
    // The type has no 'prompt-api' key. JavaScript can write one.
    const opts: unknown = { localWorkers: { 'prompt-api': fakeWorker() } };

    // The engine is passed: the refusal says that it takes no Worker.
    const passed = thrown(() => createRouter({ providers: { local: [promptApi] } }, Object.assign({}, opts)));
    expect(passed).toBeInstanceOf(InvalidConfigError);
    const message = passed instanceof Error ? passed.message : '';
    expect(message).toContain("invalid config at 'localWorkers'");
    expect(message).toContain("'prompt-api'");
    expect(message).toContain('takes no Worker');

    // The engine is not passed: the refusal still says that it takes no Worker, because
    // "pass the engine in providers.local" would only lead to the throw above.
    const absent = thrown(() => createRouter({ providers: { local: [webllm] } }, Object.assign({}, opts)));
    expect(absent).toBeInstanceOf(InvalidConfigError);
    const absentMessage = absent instanceof Error ? absent.message : '';
    expect(absentMessage).toContain("invalid config at 'localWorkers'");
    expect(absentMessage).toContain('takes no Worker');
    expect(absentMessage).not.toContain('not in providers.local');
  });

  it('accepts a Worker for an engine it holds, and a key whose value is undefined', () => {
    expect(() =>
      createRouter({ providers: { local: [webllm, transformersJs] } }, { localWorkers: { webllm: fakeWorker() } }),
    ).not.toThrow();
    // The type forbids an undefined value. JavaScript can write one, and it gives no Worker.
    const opts: unknown = { localWorkers: { 'transformers-js': undefined } };
    expect(() => createRouter({ providers: { local: [webllm] } }, Object.assign({}, opts))).not.toThrow();
  });
});
