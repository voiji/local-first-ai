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
 * The one row of the Prompt API in the catalog. The built-in models have no
 * JSON catalog. Several browsers serve a built-in model through this API under
 * the same id: Gemini Nano in Google Chrome, Phi Silica in Edge, and whatever
 * other Chromium browsers ship. Only Gemini Nano in Google Chrome was
 * measured. So the catalog row holds the number that the row held before that
 * measurement, 0.4, below the default floor, and only a router whose probe
 * identified Google Chrome reads the measured number
 * (`PROMPT_API_CHROME_ROW`, `promptApiRowFor`). A path that does not ask the
 * brand gets 0.4, never the measured number.
 */
const PROMPT_API_ROW: RegistryEntry = {
  id: modelIdOrThrow('prompt-api/text'),
  provider: 'prompt-api',
  local: true,
  quality: 0.4,
  qualitySource: 'estimated',
  qualityRef:
    'estimated: a browser that is not Google Chrome, or one the probe did not identify; its built-in model is not measured, and this is the number of the row before docs/lanes/nano-eval.md',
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
 * The row of the Prompt API in Google Chrome, whose built-in model is Gemini
 * Nano. No published score covers Gemini Nano. The number maps an MMLU-Pro
 * run of 280 questions onto the vendor scale through two calibration models
 * (docs/lanes/nano-eval.md). It is above the default floor
 * (`DEFAULT_MIN_LOCAL_QUALITY`), so the built-in model serves beside a cloud
 * provider. Every other field is the row of the catalog.
 */
const PROMPT_API_CHROME_ROW: RegistryEntry = {
  ...PROMPT_API_ROW,
  quality: 0.67,
  qualityRef:
    'estimated: Gemini Nano in Google Chrome, MMLU-Pro, 280 questions, two calibration models, 2026-12-09, docs/lanes/nano-eval.md',
};

const PROMPT_API_CATALOG: readonly RegistryEntry[] = [PROMPT_API_ROW];

/**
 * The row of the Prompt API for a browser brand (`DeviceCapabilities.browserBrand`):
 * the row of Google Chrome (0.67) for `'chrome'`, else the row of the catalog
 * (0.4). A snapshot with no brand (any other browser, or a snapshot built by
 * hand) gets the row of the catalog. `createRouter` puts it into the registry of
 * each router.
 */
export function promptApiRowFor(brand: BrowserBrand | undefined): RegistryEntry {
  return brand === 'chrome' ? PROMPT_API_CHROME_ROW : PROMPT_API_ROW;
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
