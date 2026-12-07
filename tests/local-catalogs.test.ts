import { describe, expect, it } from 'bun:test';
import { isLocalEngineId, LOCAL_CATALOGS } from '../src/adapters/local-catalogs';
import { buildRegistry } from '../src/registry';
import { promptApiAdapter, transformersJsAdapter, webllmAdapter } from './helpers/local-engines';

/**
 * The rows of a local engine are written once, in the core catalog module.
 * The engine's `catalog` and the registry read that same array.
 */
describe('LOCAL_CATALOGS', () => {
  it('each local engine serves the array of the core catalog module, not a copy', () => {
    expect(webllmAdapter.catalog).toBe(LOCAL_CATALOGS.webllm);
    expect(transformersJsAdapter.catalog).toBe(LOCAL_CATALOGS['transformers-js']);
    expect(promptApiAdapter.catalog).toBe(LOCAL_CATALOGS['prompt-api']);
  });

  it('the registry of an engine holds the rows of the core catalog module', () => {
    for (const id of ['webllm', 'transformers-js', 'prompt-api'] as const) {
      expect(buildRegistry([id]).byProvider.get(id)).toEqual([...LOCAL_CATALOGS[id]]);
      expect(LOCAL_CATALOGS[id].length).toBeGreaterThan(0);
    }
  });

  it('isLocalEngineId names the three engines and nothing else', () => {
    expect(['webllm', 'transformers-js', 'prompt-api'].every(isLocalEngineId)).toBe(true);
    for (const name of ['anthropic', 'webllm/', 'transformersJs', 'toString', '']) {
      expect(isLocalEngineId(name)).toBe(false);
    }
  });
});
