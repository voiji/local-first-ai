import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import type { LocalAdapter } from '../src/adapters/types';
import { PAGE_LOADED_MODELS } from '../src/memory-budget';
import { transformersJsAdapter, webllmAdapter } from './helpers/local-engines';

/**
 * Review finding F5 (row ai-router-05f). The page's two engine singletons,
 * `webllmAdapter` and `transformersJsAdapter`, must write their loads to
 * `PAGE_LOADED_MODELS`: that is the record whose view `createRouter` hands to the
 * memory gate (`tests/memory-loaded-models.test.ts`, "createRouter hands the page
 * record to the gate", proves the read side).
 *
 * The real engine packages are installed, and a load reaches the claim of the
 * load step before it touches the network or the GPU. So the test stands in
 * for `PAGE_LOADED_MODELS.started` and throws from it. The throw comes before
 * the load starts: nothing is downloaded, and the adapter marks no failed load
 * (`loadFailed` covers the load step only), so the singletons stay usable for
 * the other test files of this process.
 */

const call: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

class StopBeforeLoad extends Error {}

async function expectRecordedByPage(adapter: LocalAdapter): Promise<void> {
  const row = adapter.catalog.find((e) => e.peakMemoryMB !== undefined);
  if (row === undefined) throw new Error(`no ${adapter.id} row with a peak memory`);
  const suffix = row.id.slice(`${adapter.id}/`.length);
  const seen: string[] = [];
  const started = PAGE_LOADED_MODELS.started;
  PAGE_LOADED_MODELS.started = (entry) => {
    seen.push(entry.id);
    throw new StopBeforeLoad();
  };
  try {
    const model = adapter.createProvider().languageModel(suffix, { hasGPU: true });
    await expect(Promise.resolve(model.doGenerate(call))).rejects.toThrow(StopBeforeLoad);
  } finally {
    PAGE_LOADED_MODELS.started = started;
  }
  expect(seen).toEqual([row.id]);
}

describe('the engine singletons write the record that the gate reads', () => {
  it('webllmAdapter writes PAGE_LOADED_MODELS when a load starts', async () => {
    await expectRecordedByPage(webllmAdapter);
  });

  it('transformersJsAdapter writes PAGE_LOADED_MODELS when a load starts', async () => {
    await expectRecordedByPage(transformersJsAdapter);
  });

  it('nothing is left in the page record', () => {
    expect(PAGE_LOADED_MODELS.view.size).toBe(0);
  });
});
