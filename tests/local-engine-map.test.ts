import { describe, expect, it } from 'bun:test';
import { LOCAL_CATALOGS } from '../src/adapters/local-catalogs';
import type { LocalEngines } from '../src/adapters/types';
import { type AvailabilitySnapshot, canLoad, isAvailable, NO_AVAILABILITY } from '../src/availability';
import { resolveConfig } from '../src/config';
import type { RegistryEntry } from '../src/registry';
import { promptApi, promptApiAdapter, transformersJsAdapter, webllm, webllmAdapter } from './helpers/local-engines';
import { entry } from './helpers/registry-entry';

/**
 * The gates find a local entry's engine in the router's map of engines. An
 * engine that is not in the map cannot load the entry, and the entry is not
 * available.
 */
const promptRow = (): RegistryEntry => {
  const row = LOCAL_CATALOGS['prompt-api'][0];
  if (row === undefined) throw new Error('the Prompt API catalog has no row');
  return row;
};

const withPromptApi: AvailabilitySnapshot = { ...NO_AVAILABILITY, promptApi: true };

describe('the gates read the map of engines', () => {
  it('an entry whose engine is in the map is asked of that engine', () => {
    const only: LocalEngines = new Map([['prompt-api', promptApiAdapter]]);
    expect(canLoad(promptRow(), withPromptApi, only)).toBe(true);
    expect(isAvailable(promptRow(), withPromptApi, only)).toBe(true);
  });

  it('an entry whose engine is absent from the map can not load and is not available', () => {
    const others: LocalEngines = new Map([
      ['webllm', webllmAdapter],
      ['transformers-js', transformersJsAdapter],
    ]);
    for (const local of [others, new Map()]) {
      expect(canLoad(promptRow(), withPromptApi, local)).toBe(false);
      expect(isAvailable(promptRow(), withPromptApi, local)).toBe(false);
    }
  });

  it('a cloud entry is available with any map', () => {
    const cloud = entry('anthropic/x');
    expect(canLoad(cloud, NO_AVAILABILITY, new Map())).toBe(true);
    expect(isAvailable(cloud, NO_AVAILABILITY, new Map())).toBe(true);
  });
});

describe('resolveConfig builds the map of engines', () => {
  it('holds the enabled engines in the fixed order', () => {
    const resolved = resolveConfig({ providers: { local: [promptApi, webllm] } });
    expect([...resolved.localEngines.keys()]).toEqual(['webllm', 'prompt-api']);
    expect(resolved.localEngines.get('webllm')).toBe(webllmAdapter);
  });

  it('is empty for a cloud-only configuration', () => {
    expect(resolveConfig({ providers: { anthropic: 'sk-test' } }).localEngines.size).toBe(0);
  });
});
