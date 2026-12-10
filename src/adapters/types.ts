import type { LanguageModelV4 } from '@ai-sdk/provider';
import type { AvailabilitySnapshot } from '../availability';
import type { BrowserEngine } from '../probes/device';
import type { RegistryEntry } from '../registry';
import type { ProviderApiConfig } from '../schemas';
import type { ModelId } from '../types/branded';

/**
 * The cloud provider keys recognised by ResolvedConfig.providers. Kept in
 * sync with src/schemas.ts ConfigSchema so an adapter's `id` is a known
 * key of `resolved.providers` — the lookup in createProviderClients is
 * type-safe without a cast.
 */
export type CloudProviderName =
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'openrouter'
  | 'groq'
  | 'cerebras'
  | 'nvidia'
  | 'sambanova'
  | 'hyperbolic'
  | 'mistral';

/**
 * Local-adapter ids that honor `localWorkers`. Constraining the
 * Worker-map keys to this union catches typos at compile time
 * (`{ 'transformer-js': w }` becomes a type error) and documents
 * which engines actually do something with a Worker. Update when
 * a new local adapter starts honoring workers.
 */
export type LocalAdapterId = 'transformers-js' | 'webllm';

/** The ids of the local engines. Each is the `provider` of its catalog rows. */
export type LocalEngineId = 'webllm' | 'transformers-js' | 'prompt-api';

/**
 * Each engine local-first-ai routes to ships as a single Adapter file. The
 * adapter owns its catalog, knows how to construct the AI-SDK V4
 * provider, and (for local engines) knows how to probe its own cache.
 *
 * Adding a new transport = drop a new adapter file. Routing / ranking /
 * eligibility logic in src/index.ts iterates adapters generically;
 * nothing knows about specific provider strings.
 */

/**
 * Runtime signal threaded into per-call language-model construction.
 *
 * `hasGPU` — required because some engines (transformers-js) need an
 *   explicit device override on no-WebGPU browsers; their default
 *   resolves to `'cpu'`, which transformers.js 3.x rejects in browser.
 *
 * `workers` — optional Web Workers handed off to engines that can run
 *   off-main-thread, keyed by adapter id (`'transformers-js'`,
 *   `'webllm'`). Each adapter requires its own Worker built from its
 *   own handler script (`TransformersJSWorkerHandler` vs
 *   `WebWorkerMLCEngineHandler`); they can't share one. Supplying a
 *   Worker keeps the UI responsive during inference: critical on
 *   no-WebGPU browsers where WASM monopolizes the main thread, and
 *   helpful on WebGPU paths during shader compile stalls.
 *
 * `browserEngine` — optional. The transformers-js adapter reads it with the
 *   measured speeds of a row to pick the faster device. Absent means unknown.
 *
 * Add fields here as new adapter constraints surface.
 */
export interface BuildContext {
  readonly hasGPU: boolean;
  readonly browserEngine?: BrowserEngine;
  readonly workers?: Readonly<Partial<Record<LocalAdapterId, Worker>>>;
}

/**
 * Builds a per-call `LanguageModelV4` from a catalog suffix and the
 * runtime build context. Each adapter returns one of these from
 * `createProvider`; the router calls a single method without ever
 * seeing the underlying provider client or any per-engine settings
 * shape. Cloud adapters ignore `ctx`; local adapters that care
 * (transformers-js device, webllm worker) close over the relevant
 * fields inside the closure.
 *
 * Replaces the older `ProviderClient { languageModel(id, settings?:
 * unknown) }` shape — that exposed the settings seam at the router
 * boundary; this hides it inside the adapter.
 */
export interface LanguageModelBuilder {
  languageModel(suffix: string, ctx: BuildContext): LanguageModelV4;
}

export interface AdapterBase {
  /** Unique adapter id. Matches the `provider` field on RegistryEntry. */
  readonly id: string;
  /** Models this adapter serves. */
  readonly catalog: readonly RegistryEntry[];
}

export interface CloudAdapter extends AdapterBase {
  readonly kind: 'cloud';
  /** Cloud-provider id; matches a known key in ResolvedConfig.providers. */
  readonly id: CloudProviderName;
  /** Construct a builder bound to this provider's API key. */
  createProvider(config: ProviderApiConfig): LanguageModelBuilder;
}

export interface LocalAdapter extends AdapterBase {
  readonly kind: 'local';
  /** The engine id. Matches the `provider` field of its catalog rows. */
  readonly id: LocalEngineId;
  /**
   * `true` for browser-shipped engines (Chrome's Built-in AI / Gemini Nano).
   * Drives tier 0 in rankByTier — these win over cached webllm because the
   * runtime ships with the browser, no per-page WebGPU context needed.
   */
  readonly builtIn: boolean;
  /**
   * Quick check whether this adapter's runtime is supported in the current
   * environment. Sync or async; binary. Tests inject deterministic results.
   */
  isSupported(): boolean | Promise<boolean>;
  /**
   * Whether a specific model from this adapter's catalog is cached locally.
   * Different adapters use different storage backends (IndexedDB vs Cache
   * API); each implements its own probe. Always `true` for built-in
   * adapters where there's no per-model cache concept.
   */
  isCached(modelId: ModelId): Promise<boolean>;
  /**
   * Synchronous "could this entry load on the current device?" gate. Each
   * adapter consults the appropriate availability flags (prompt-api needs
   * `av.promptApi`; transformers-js needs `av.transformersJs`; webllm
   * needs WebGPU + VRAM + memory headroom). Ignored cache state — this
   * gate is the loadable-fallback path; isEntryAvailable adds the cache
   * requirement.
   *
   * Imports the AvailabilitySnapshot type only — runtime adapter logic
   * stays per-adapter so adding a new local engine doesn't require
   * touching availability.ts.
   */
  canLoadEntry(entry: RegistryEntry, av: AvailabilitySnapshot): boolean;
  /**
   * Synchronous "could this entry serve immediately?" gate. Implies
   * canLoadEntry + per-adapter cache requirement. For webllm: adds
   * `av.cachedModels.has(entry.id)`. For prompt-api/transformers-js
   * (no per-model cache): equivalent to canLoadEntry.
   */
  isEntryAvailable(entry: RegistryEntry, av: AvailabilitySnapshot): boolean;
  /**
   * Whether this entry is off: it cannot serve, and no call of the router ends
   * that. A package that failed its import and a transformers.js engine marked
   * broken stay off for the life of the page, for every entry of the engine. A
   * built-in model that Chrome reported away is off until Chrome reports it
   * `available` (`isSupported`). An entry that a Worker hold of another model
   * refuses is off once that hold lasts for the page (`createWorkerOwners`).
   * On WebLLM that is when the load of the holder succeeded. On transformers.js
   * it is when that load ended, however it ended, because that engine never
   * gives a Worker back. The router then moves `control.current` off the entry.
   *
   * A state that can end in the page is not this. A stall ends when its call
   * ends (`CallQueue.stalled`). On WebLLM, a Worker hold ends when the load of
   * its holder fails, so it is not off while that load runs. A refusal of the memory budget ends when a pinned
   * call loads the entry, because a pinned call skips that gate and a loaded
   * entry passes it (`fitsMemoryBudget`). Each of these leaves the entry on.
   */
  isOff(entry: RegistryEntry, av: AvailabilitySnapshot): boolean;
  /**
   * Map a catalog id to the underlying base model id on HuggingFace.
   * Returns null when the adapter has no such model (e.g. prompt-api:
   * Gemini Nano is not on HuggingFace).
   */
  baseModelIdFor(catalogId: ModelId): string | null;
  /** Construct a builder. Local adapters take no config. */
  createProvider(): LanguageModelBuilder;
}

export type Adapter = CloudAdapter | LocalAdapter;

/**
 * One local engine of this page. Get it from its subpath:
 *   import { webllm } from 'local-first-ai/webllm';
 *   import { transformersJs } from 'local-first-ai/transformers-js';
 *   import { promptApi } from 'local-first-ai/prompt-api';
 * Each subpath exports ONE instance for the page. Pass it in
 * `providers.local` and in `probeBrowser({ local })`. The members of this type
 * are internal and can change in a minor release.
 */
export type LocalEngine = LocalAdapter;

/**
 * The local engines of one router, by id: the engines the application passed.
 * A local entry whose engine is not here cannot load and is not available.
 */
export type LocalEngines = ReadonlyMap<LocalEngineId, LocalAdapter>;
