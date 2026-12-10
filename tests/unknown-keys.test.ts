import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import { NO_AVAILABILITY } from '../src/availability';
import { resolveConfig, unknownKey } from '../src/config';
import { InvalidConfigError, InvalidProviderConfigError } from '../src/errors';
import { createRouter } from '../src/index';
import { probeBrowser } from '../src/probes/browser';
import { buildRegistry } from '../src/registry';
import { CONFIG_KEYS, ConfigSchema, PROVIDER_API_KEYS, ProviderApiConfigSchema } from '../src/schemas';
import { webllm } from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';

const anthropic = { anthropic: 'sk-test' };

describe('unknownKey', () => {
  it('returns the first own key that the list does not accept', () => {
    expect(unknownKey({ a: 1, b: 2, c: 3 }, ['a'])).toBe('b');
    expect(unknownKey({ a: 1 }, ['a', 'b'])).toBeUndefined();
    expect(unknownKey({}, [])).toBeUndefined();
  });

  it('returns a key whose value is undefined: the key is unknown, whatever its value', () => {
    expect(unknownKey({ a: undefined }, [])).toBe('a');
  });

  it('finds nothing in a value that is no object, so the schema gives its own error', () => {
    for (const input of [undefined, null, 5, 'abc', true, () => 1]) {
      expect(unknownKey(input, [])).toBeUndefined();
    }
  });

  it('refuses constructor from JSON.parse, which Valibot treats as known', () => {
    expect(unknownKey(JSON.parse('{"a":1,"constructor":1}'), ['a'])).toBe('constructor');
  });

  it('refuses __proto__ from JSON.parse, which is an own key there', () => {
    expect(unknownKey(JSON.parse('{"a":1,"__proto__":1}'), ['a'])).toBe('__proto__');
  });

  it('reads no inherited key', () => {
    const input: Record<string, unknown> = Object.create({ inherited: 1 });
    input.a = 1;
    expect(unknownKey(input, ['a'])).toBeUndefined();
  });
});

describe('the strict schemas, parsed directly', () => {
  it('ConfigSchema refuses an unknown key at the top level', () => {
    expect(v.safeParse(ConfigSchema, { providers: anthropic, privcy: 'local' }).success).toBe(false);
    expect(v.safeParse(ConfigSchema, { providers: anthropic, privacy: 'local' }).success).toBe(true);
  });

  it('ProviderApiConfigSchema refuses an unknown key', () => {
    expect(v.safeParse(ProviderApiConfigSchema, { apiKey: 'sk-test', baseUrl: '/p' }).success).toBe(false);
    expect(v.safeParse(ProviderApiConfigSchema, { apiKey: 'sk-test', baseURL: '/p' }).success).toBe(true);
  });
});

describe('the top level of the configuration', () => {
  it('refuses a misspelled privacy, which used to resolve with privacy any', () => {
    const run = () => resolveConfig({ providers: anthropic, privcy: 'local' });
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'privcy': unknown key 'privcy'");
    expect(run).toThrow(`The accepted keys are ${CONFIG_KEYS.join(', ')}.`);
  });

  it('refuses it through createRouter(), whose snapshot parse used to drop the key', () => {
    const cfg: unknown = { providers: anthropic, minLocalQualty: 0.3 };
    const run = () => createRouter(JSON.parse(JSON.stringify(cfg)));
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'minLocalQualty': unknown key 'minLocalQualty'");
  });

  it('refuses constructor and __proto__ from JSON.parse', () => {
    for (const key of ['constructor', '__proto__']) {
      const run = () => createRouter(JSON.parse(`{"providers":{"anthropic":"sk-test"},"${key}":1}`));
      expect(run).toThrow(InvalidConfigError);
      expect(run).toThrow(`invalid config at '${key}': unknown key '${key}'`);
    }
  });

  it('keeps the error of a known key written as undefined: the value is refused, not the key', () => {
    const run = () => resolveConfig({ providers: anthropic, privacy: undefined });
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'privacy': Invalid type");
  });

  it('keeps the error of a configuration with no providers object', () => {
    const run = () => resolveConfig({ privacy: 'local' });
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'providers': Invalid key");
  });

  it('lists as accepted every key of Config', () => {
    expect([...CONFIG_KEYS].sort()).toEqual(
      [
        'providers',
        'privacy',
        'costCeiling',
        'localPreference',
        'costPreference',
        'pin',
        'quality',
        'minLocalQuality',
        'localStallMs',
        'minLocalTokensPerSecond',
      ].sort(),
    );
  });
});

describe('providers: inherited names through createRouter()', () => {
  // Before this lane the check of providers ran in resolveConfig, after the
  // snapshot parse of createRouter() had dropped these names.
  it('refuses constructor and __proto__ in providers', () => {
    for (const key of ['constructor', '__proto__']) {
      const run = () => createRouter(JSON.parse(`{"providers":{"anthropic":"sk-test","${key}":"k"}}`));
      expect(run).toThrow(InvalidProviderConfigError);
      expect(run).toThrow(`invalid config for provider 'providers.${key}': unknown key '${key}'`);
    }
  });
});

describe('a provider object', () => {
  it('refuses a misspelled baseURL, which used to send calls past the proxy', () => {
    const run = () => resolveConfig({ providers: { anthropic: { apiKey: 'sk-test', baseUrl: '/api/proxy' } } });
    expect(run).toThrow(InvalidProviderConfigError);
    expect(run).toThrow("invalid config for provider 'providers.anthropic.baseUrl': unknown key 'baseUrl'");
    expect(run).toThrow(`The accepted keys are ${PROVIDER_API_KEYS.join(', ')}.`);
  });

  it('refuses it through createRouter()', () => {
    const run = () => createRouter({ providers: { openai: { apiKey: 'sk-test', header: { a: 'b' } } } } as never);
    expect(run).toThrow(InvalidProviderConfigError);
    expect(run).toThrow("'providers.openai.header'");
  });

  it('refuses constructor from JSON.parse', () => {
    const input: unknown = JSON.parse('{"providers":{"anthropic":{"apiKey":"sk-test","constructor":"x"}}}');
    expect(() => resolveConfig(input)).toThrow("unknown key 'constructor'");
  });

  it('lists as accepted every key of ProviderApiConfig', () => {
    expect([...PROVIDER_API_KEYS].sort()).toEqual(['apiKey', 'baseURL', 'fetch', 'headers']);
  });

  it('still takes a provider given as a string, and the list of local engines', () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test', local: [webllm] } })).not.toThrow();
  });
});

describe('with() overrides', () => {
  const parent = () => createRouter({ providers: anthropic }).control;

  it('refuses a misspelled override, which used to be dropped', () => {
    const run = () => parent().with({ privcy: 'local' } as never);
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'privcy': unknown key 'privcy'");
    expect(run).toThrow(`The accepted keys are ${CONFIG_KEYS.join(', ')}.`);
  });

  it('refuses __proto__ from JSON.parse', () => {
    expect(() => parent().with(JSON.parse('{"__proto__":1}'))).toThrow("unknown key '__proto__'");
  });

  it('keeps the parent value for a known override written as undefined', () => {
    const control = createRouter({ providers: anthropic, pin: 'anthropic/claude-sonnet-5-5' }).control;
    const child = control.with({ pin: undefined } as never);
    expect(child.control.current.get().id).toBe('anthropic/claude-sonnet-5-5');
  });

  it('still takes providers, which a child ignores (board row ai-router-any)', () => {
    expect(() => parent().with({ providers: { openai: 'sk-test' } })).not.toThrow();
  });

  it('refuses a quality key that names no model', () => {
    const run = () => parent().with({ quality: { 'anthropic/claude-nonexistent': 0.9 } });
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'quality.anthropic/claude-nonexistent'");
  });
});

describe('RouterOptions', () => {
  it('refuses a misspelled option, which used to run with NO_AVAILABILITY', () => {
    const run = () => createRouter({ providers: anthropic }, { availabilty: NO_AVAILABILITY } as never);
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow("invalid config at 'availabilty': unknown key 'availabilty'");
    expect(run).toThrow('The accepted keys are availability, loadEngine, crossTab, prep, localWorkers, internals.');
  });

  it('refuses constructor from JSON.parse', () => {
    expect(() => createRouter({ providers: anthropic }, JSON.parse('{"constructor":1}'))).toThrow(
      "unknown key 'constructor'",
    );
  });

  it('takes a known option written as undefined, as before', () => {
    expect(() => createRouter({ providers: anthropic }, { availability: undefined } as never)).not.toThrow();
  });
});

describe('probeBrowser options', () => {
  it('refuses a misspelled option, which used to probe every WebLLM model', async () => {
    const run = probeBrowser({ local: [webllm], webllmCandidate: [] } as never);
    await expect(run).rejects.toThrow(InvalidConfigError);
    await expect(probeBrowser({ local: [webllm], webllmCandidate: [] } as never)).rejects.toThrow(
      "invalid config at 'webllmCandidate': unknown key 'webllmCandidate'. The accepted keys are local, webllmCandidates, detectPromptApi, detectTransformersJs.",
    );
  });

  it('refuses __proto__ from JSON.parse', async () => {
    const opts = { ...JSON.parse('{"__proto__":1}'), local: [webllm] };
    // A spread does not copy __proto__ as a key, so set it as an own key.
    Object.defineProperty(opts, '__proto__', { value: 1, enumerable: true });
    await expect(probeBrowser(opts)).rejects.toThrow("unknown key '__proto__'");
  });

  it('keeps its error for options that are no object', async () => {
    await expect(probeBrowser(undefined as never)).rejects.toThrow(InvalidProviderConfigError);
  });
});

describe('the record form of quality', () => {
  const catalog = buildRegistry(['anthropic']);
  const anthropicIds = [...catalog.byId.keys()];

  it('refuses a key that names no model, and lists the models of its provider', () => {
    const run = () => resolveConfig({ providers: anthropic, quality: { 'anthropic/claude-nonexistent': 0.9 } });
    expect(run).toThrow(InvalidConfigError);
    expect(run).toThrow(
      `invalid config at 'quality.anthropic/claude-nonexistent': unknown key 'anthropic/claude-nonexistent'. The accepted keys are ${anthropicIds.join(', ')}.`,
    );
  });

  it('lists every model when the provider part names no provider', () => {
    const run = () => resolveConfig({ providers: anthropic, quality: { 'opnai/gpt-x': 0.5 } });
    expect(run).toThrow("unknown key 'opnai/gpt-x'");
    expect(run).toThrow(anthropicIds.join(', '));
    expect(run).toThrow('webllm/');
  });

  it('takes a model of a provider that this configuration does not enable', () => {
    const openaiId = [...buildRegistry(['openai']).byId.keys()][0];
    expect(openaiId).toBeDefined();
    expect(() => resolveConfig({ providers: anthropic, quality: { [String(openaiId)]: 0.5 } })).not.toThrow();
  });

  it('refuses constructor from JSON.parse through createRouter(), which the record parse drops', () => {
    const run = () =>
      createRouter(
        { providers: anthropic, quality: JSON.parse('{"constructor":0.5}') },
        { internals: { clock: { now: () => 0 } } },
      );
    expect(run).toThrow("'quality.constructor'");
  });

  it('takes the function form, whatever it does', () => {
    expect(() => resolveConfig({ providers: anthropic, quality: () => null })).not.toThrow();
  });

  it('reaches a router built with a real provider', () => {
    const run = () =>
      createRouter({ providers: { anthropic: offlineAnthropic }, quality: { 'anthropic/x': 0.5 } } as never);
    expect(run).toThrow("unknown key 'anthropic/x'");
  });
});
