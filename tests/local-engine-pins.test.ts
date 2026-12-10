import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as v from 'valibot';
import { CatalogJsonSchema } from '../src/adapters/catalog';
import { parseConfig, resolveConfig } from '../src/config';
import { InvalidProviderConfigError, LocalEngineUnusableError, LocalWorkerHeldError } from '../src/errors';
import { NO_CAPS } from '../src/pipeline/constants';

const BASE = {
  id: 'some/model',
  quality: 0.5,
  qualitySource: 'estimated',
  contextWindow: 4096,
  tools: false,
  vision: false,
  costTier: 'free',
  typicalFirstTokenMs: 100,
};

describe('catalog dtype names', () => {
  // The names transformers.js gives its ONNX builds. A name that the schema
  // loses makes a catalog that names it fail to load.
  const NAMES = ['fp32', 'fp16', 'q8', 'int8', 'uint8', 'q4', 'bnb4', 'q4f16'];

  for (const name of NAMES) {
    it(`accepts '${name}' for both device kinds`, () => {
      const parsed = v.safeParse(CatalogJsonSchema, [{ ...BASE, dtype: { webgpu: name, wasm: name } }]);
      expect(parsed.success).toBe(true);
    });
  }

  it("rejects an empty name and 'auto', which name no build", () => {
    for (const name of ['', 'auto']) {
      const parsed = v.safeParse(CatalogJsonSchema, [{ ...BASE, dtype: { webgpu: name, wasm: 'q8' } }]);
      expect(parsed.success).toBe(false);
    }
  });
});

describe('errors of the local engines', () => {
  it('LocalEngineUnusableError names the engine, the reload and its cause', () => {
    const cause = new Error('boom');
    const e = new LocalEngineUnusableError('transformers-js', cause);
    expect(e.name).toBe('LocalEngineUnusableError');
    expect(e.message).toBe("local-first-ai: local engine 'transformers-js' is unusable until the page reloads");
    expect(e.cause).toBe(cause);
  });

  it('LocalWorkerHeldError names the engine, the holder and the refused model', () => {
    const e = new LocalWorkerHeldError('webllm', 'model-a', 'model-b');
    expect(e.name).toBe('LocalWorkerHeldError');
    expect(e.message).toContain("'webllm'");
    expect(e.message).toContain("'model-a'");
    expect(e.message).toContain("'model-b'");
  });
});

// `isEngineLoadError` in `src/index.ts` knows a load failure of a local engine
// by these two messages. A new version of a provider package that words them
// another way must fail here, and not go unnoticed.
describe('the load errors of the provider packages', () => {
  const sourceOf = (pkg: string): string =>
    readFileSync(new URL(`../node_modules/@browser-ai/${pkg}/dist/index.mjs`, import.meta.url), 'utf8');

  it('web-llm throws a LoadSettingError that begins "Failed to initialize WebLLM engine"', () => {
    expect(sourceOf('web-llm')).toContain(
      'throw new LoadSettingError({\n        message: `Failed to initialize WebLLM engine: ',
    );
  });

  it('transformers-js throws a LoadSettingError that begins "Failed to initialize TransformersJS model"', () => {
    expect(sourceOf('transformers-js')).toContain(
      'throw new LoadSettingError({\n        message: `Failed to initialize TransformersJS model: ',
    );
  });
});

describe('small facts', () => {
  it('NO_CAPS requires nothing, and says so field by field', () => {
    expect(NO_CAPS).toEqual({ tools: false, json: false, vision: false, longContext: false });
  });

  it('a configuration with no floor carries no minLocalQuality key', () => {
    const cfg = resolveConfig({ providers: { anthropic: 'sk-ant-test-key-for-unit-tests' } });
    expect('minLocalQuality' in cfg).toBe(false);
    const withFloor = resolveConfig({
      providers: { anthropic: 'sk-ant-test-key-for-unit-tests' },
      minLocalQuality: 0.3,
    });
    expect(withFloor.minLocalQuality).toBe(0.3);
  });
});

describe('parseConfig keeps only what the caller gave', () => {
  it('fails, and does not throw, on input with no providers object', () => {
    for (const input of [{}, null, 5, { providers: 5 }, { providers: null }]) {
      expect(parseConfig(input).success).toBe(false);
    }
  });

  it('rejects a provider written as undefined, so later code never meets one', () => {
    const input = { providers: { anthropic: undefined, openai: 'sk-openai-test-key-for-unit-tests' } };
    expect(parseConfig(input).success).toBe(false);
    expect(() => resolveConfig(input)).toThrow(InvalidProviderConfigError);
  });
});
