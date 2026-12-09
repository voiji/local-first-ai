import * as v from 'valibot';
import type { BrowserBrand } from '../probes/device';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { type CatalogJsonEntry, CatalogJsonSchema, toRegistryEntry } from './catalog';
import transformersJsCatalogJson from './transformers-js-catalog.json';
import type { LocalAdapterId, LocalEngineId } from './types';
import webllmCatalogJson from './webllm-catalog.json';

/**
 * The catalog rows of the local engines. They live in the core, not in the
 * engines: the registry (`buildRegistry`) and `allWebllmSuffixes` read them
 * with no engine, and each engine reads its own rows from here. So each row
 * is written once.
 *
 * The catalogs are kept by hand. A person edits `webllm-catalog.json` and
 * `transformers-js-catalog.json`.
 * Check: `bun run scripts/verify-local-catalogs.ts`
 */

/**
 * The WebLLM catalog, parsed once. Every id is a record of MLC's
 * `prebuiltAppConfig`, and each row states where its quality number comes
 * from (`qualitySource`).
 */
export const WEBLLM_CATALOG_JSON: readonly CatalogJsonEntry[] = v.parse(CatalogJsonSchema, webllmCatalogJson);

/**
 * The transformers.js catalog, parsed once. Each row names its ONNX build per
 * device kind (`dtype`), and its memory fields describe the larger of those
 * builds. The rule behind the memory fields is `scripts/local-memory-rule.ts`.
 *
 * Catalog ids ARE the canonical ONNX repo paths transformers.js loads, which
 * keeps the cache probe deterministic without a separate map.
 */
export const TRANSFORMERS_JS_CATALOG_JSON: readonly CatalogJsonEntry[] = v.parse(
  CatalogJsonSchema,
  transformersJsCatalogJson,
);

/**
 * The one row of the Prompt API. The built-in models have no JSON catalog.
 * This is the row of Chrome, whose built-in model is Gemini Nano. Edge serves
 * Phi Silica through the same API, under the same id, with the number of
 * `PROMPT_API_EDGE_ROW`. `promptApiRowFor` picks one of the two.
 */
const PROMPT_API_ROW: RegistryEntry = {
  id: modelIdOrThrow('prompt-api/text'),
  provider: 'prompt-api',
  local: true,
  quality: 0.67,
  // No published score covers Gemini Nano. The number maps an MMLU-Pro run
  // of 280 questions onto the vendor scale through two calibration models
  // (docs/lanes/nano-eval.md). It is above the default floor
  // (`DEFAULT_MIN_LOCAL_QUALITY`), so the built-in model serves beside a
  // cloud provider. The run measured Gemini Nano in Chrome only.
  qualitySource: 'estimated',
  qualityRef:
    'estimated: Gemini Nano in Chrome, MMLU-Pro, 280 questions, two calibration models, 2026-12-09, docs/lanes/nano-eval.md. Edge (Phi Silica) is not measured and keeps 0.4',
  // Browser-built-in engines aren't in OpenRouter either; capability
  // fields declared at adapter level rather than aggregator-sourced.
  capabilitySource: 'provider',
  capabilities: { tools: false, vision: false, audio: false, json: false, contextWindow: 4_000 },
  costTier: 'free',
  frontier: false,
  typicalFirstTokenMs: 100,
  sizeMB: 0,
  vramMB: 0,
  builtIn: true,
};

/**
 * The row of the Prompt API in Edge. Edge serves its own built-in model, Phi
 * Silica, which nobody measured. It keeps the number that the row held
 * before the run of docs/lanes/nano-eval.md, 0.4, below the default floor:
 * with a cloud provider, the cloud answers. Every other field is the row of
 * Chrome.
 */
const PROMPT_API_EDGE_ROW: RegistryEntry = {
  ...PROMPT_API_ROW,
  quality: 0.4,
  qualityRef:
    'estimated: Phi Silica in Edge, not measured; the number of the built-in row before docs/lanes/nano-eval.md',
};

const PROMPT_API_CATALOG: readonly RegistryEntry[] = [PROMPT_API_ROW];

/**
 * The row of the Prompt API for a browser brand (`DeviceCapabilities.browserBrand`):
 * the row of Edge for `'edge'`, else the row of Chrome. A snapshot with no brand
 * (a browser that is not Edge, or a snapshot built by hand) gets the row of
 * Chrome. `aiRouter` puts it into the registry of each router.
 */
export function promptApiRowFor(brand: BrowserBrand | undefined): RegistryEntry {
  return brand === 'edge' ? PROMPT_API_EDGE_ROW : PROMPT_API_ROW;
}

/** The registry rows of each local engine. An engine's `catalog` is the same array. */
export const LOCAL_CATALOGS: Readonly<Record<LocalEngineId, readonly RegistryEntry[]>> = {
  webllm: WEBLLM_CATALOG_JSON.map((e) => toRegistryEntry(e, 'webllm')),
  'transformers-js': TRANSFORMERS_JS_CATALOG_JSON.map((e) => toRegistryEntry(e, 'transformers-js')),
  'prompt-api': PROMPT_API_CATALOG,
};

/**
 * Whether a name is the id of a local engine. The keys of `LOCAL_CATALOGS`
 * are every `LocalEngineId` (its type is a `Record` of the union), so the
 * test and the type cannot disagree.
 */
export function isLocalEngineId(name: string): name is LocalEngineId {
  return Object.hasOwn(LOCAL_CATALOGS, name);
}

/**
 * The engines that run a model in a Worker from `localWorkers`. Its type is a
 * `Record` of `LocalAdapterId`, the key type of `localWorkers`, so the guard
 * below and that type cannot disagree. The Prompt API is not here: Chrome runs
 * Gemini Nano in its own process.
 */
const WORKER_ENGINES: Readonly<Record<LocalAdapterId, true>> = { webllm: true, 'transformers-js': true };

/** Whether a local engine takes a Worker from `localWorkers`. */
export function takesWorker(id: LocalEngineId): id is LocalAdapterId {
  return Object.hasOwn(WORKER_ENGINES, id);
}
