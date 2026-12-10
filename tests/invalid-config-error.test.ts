import { describe, expect, it } from 'bun:test';
import { type AvailabilitySnapshot, NO_AVAILABILITY } from '../src/availability';
import { resolveConfig } from '../src/config';
import { InvalidConfigError, InvalidProviderConfigError } from '../src/errors';
import { createRouter } from '../src/index';
import { probeBrowser } from '../src/probes/browser';
import { promptApi, transformersJs, webllm } from './helpers/local-engines';

/**
 * Which class each configuration error has (bd ai-router-j3c, the owner's
 * decision of 2026-12-09). An error inside `providers` is an
 * `InvalidProviderConfigError` with its old message. Every other path is an
 * `InvalidConfigError` with the message `local-first-ai: invalid config at '<path>': ...`.
 * The provider class extends the other one, so each "other" case also asserts
 * that the error is NOT the provider class.
 */

const anthropic = { anthropic: 'sk-test' };

/** The error that `fn` throws. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('the call did not throw');
}

/** The error that `promise` rejects with. */
async function rejected(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('the promise did not reject');
}

function expectOther(err: unknown, path: string): void {
  expect(err).toBeInstanceOf(InvalidConfigError);
  expect(err).not.toBeInstanceOf(InvalidProviderConfigError);
  expect(err instanceof Error ? err.message : '').toStartWith(`local-first-ai: invalid config at '${path}': `);
}

function expectProvider(err: unknown, path: string): void {
  expect(err).toBeInstanceOf(InvalidProviderConfigError);
  expect(err instanceof Error ? err.message : '').toStartWith(
    `local-first-ai: invalid config for provider '${path}': `,
  );
}

describe('InvalidConfigError: every path outside providers', () => {
  it('an unknown key at the top level', () => {
    expectOther(
      thrown(() => resolveConfig({ providers: anthropic, privcy: 'local' })),
      'privcy',
    );
  });

  it('a value at the top level that the schema refuses', () => {
    expectOther(
      thrown(() => resolveConfig({ providers: anthropic, minLocalQuality: 2 })),
      'minLocalQuality',
    );
  });

  it('a configuration that is no object', () => {
    expectOther(
      thrown(() => resolveConfig(null)),
      '<root>',
    );
  });

  it('a configuration with no providers object, or one that is no object', () => {
    expectOther(
      thrown(() => resolveConfig({})),
      'providers',
    );
    expectOther(
      thrown(() => resolveConfig({ providers: 5 })),
      'providers',
    );
  });

  it('a quality key that names no model', () => {
    expectOther(
      thrown(() => resolveConfig({ providers: anthropic, quality: { 'anthropic/claude-nonexistent': 0.9 } })),
      'quality.anthropic/claude-nonexistent',
    );
  });

  it('a quality value out of range', () => {
    expectOther(
      thrown(() => resolveConfig({ providers: anthropic, quality: { 'anthropic/claude-sonnet-5-5': 2 } })),
      'quality.anthropic/claude-sonnet-5-5',
    );
  });

  it('an unknown key of with()', () => {
    const { control } = createRouter({ providers: anthropic });
    expectOther(
      thrown(() => control.with({ privcy: 'local' } as never)),
      'privcy',
    );
  });

  it('a value of with() that the schema refuses', () => {
    const { control } = createRouter({ providers: anthropic });
    expectOther(
      thrown(() => control.with({ minLocalQuality: 1.01 })),
      'minLocalQuality',
    );
  });

  it('an unknown option of createRouter()', () => {
    expectOther(
      thrown(() => createRouter({ providers: anthropic }, { availabilty: NO_AVAILABILITY } as never)),
      'availabilty',
    );
  });

  it('a Worker in localWorkers, an option of createRouter()', () => {
    const worker: unknown = { postMessage: () => {}, terminate: () => {} };
    const opts: unknown = { localWorkers: { 'transformers-js': worker } };
    expectOther(
      thrown(() => createRouter({ providers: { local: [webllm] } }, Object.assign({}, opts))),
      'localWorkers',
    );
    const promptApiOpts: unknown = { localWorkers: { 'prompt-api': worker } };
    expectOther(
      thrown(() => createRouter({ providers: { local: [promptApi] } }, Object.assign({}, promptApiOpts))),
      'localWorkers',
    );
  });

  it('a caller key that is spelled like a path inside providers: the class comes from where the key is', () => {
    expectOther(
      thrown(() => resolveConfig({ providers: anthropic, 'providers.anthropic': 'k' })),
      'providers.anthropic',
    );
    const { control } = createRouter({ providers: anthropic });
    expectOther(
      thrown(() => control.with({ 'providers.x': 1 } as never)),
      'providers.x',
    );
    expectOther(
      thrown(() => createRouter({ providers: anthropic }, { 'providers.x': 1 } as never)),
      'providers.x',
    );
  });

  it('an unknown option of probeBrowser()', async () => {
    expectOther(await rejected(probeBrowser({ local: [webllm], webllmCandidate: [] } as never)), 'webllmCandidate');
    expectOther(await rejected(probeBrowser({ local: [webllm], 'providers.x': 1 } as never)), 'providers.x');
  });
});

describe('InvalidProviderConfigError: every path inside providers, with its old message', () => {
  it('an unknown key of providers', () => {
    expectProvider(
      thrown(() => resolveConfig({ providers: { anthropc: 'sk-test' } })),
      'providers.anthropc',
    );
  });

  it('an unknown key of a provider object', () => {
    expectProvider(
      thrown(() => resolveConfig({ providers: { anthropic: { apiKey: 'sk-test', baseUrl: '/x' } } })),
      'providers.anthropic.baseUrl',
    );
  });

  it('a provider value that the schema refuses', () => {
    expectProvider(
      thrown(() => resolveConfig({ providers: { anthropic: true } })),
      'providers.anthropic',
    );
  });

  it('a path of three parts from the schema keeps every part', () => {
    expectProvider(
      thrown(() => resolveConfig({ providers: { local: [5] } })),
      'providers.local.0',
    );
  });

  it('a placeholder API key', () => {
    expectProvider(
      thrown(() => resolveConfig({ providers: { anthropic: 'placeholder' } })),
      'anthropic',
    );
  });

  it('a local that is no list of engines, and two engines with one id', () => {
    expectProvider(
      thrown(() => resolveConfig({ providers: { local: true } })),
      'providers.local',
    );
    expectProvider(
      thrown(() => resolveConfig({ providers: { local: [webllm, { ...webllm }] } })),
      'providers.local',
    );
  });

  it('the local option of probeBrowser(), which takes the error of providers.local', async () => {
    const opts: unknown = { local: true };
    expectProvider(await rejected(probeBrowser(Object.assign({ local: [] }, opts))), 'local');
  });

  it('an engine of providers.local that the availability snapshot did not probe', () => {
    const availability: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000 },
      cachedModels: new Set(),
      probedEngines: new Set(['webllm']),
    };
    expectProvider(
      thrown(() => createRouter({ providers: { local: [webllm, transformersJs] } }, { availability })),
      'local',
    );
  });
});
