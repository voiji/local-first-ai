import { type AnthropicProvider, createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI, type OpenAIProvider } from '@ai-sdk/openai';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { type BrowserAIProvider, createBrowserAI } from '@browser-ai/core';
import { createTransformersJS, type TransformersJSProvider } from '@browser-ai/transformers-js';
import { createWebLLM, type WebLLMProvider } from '@browser-ai/web-llm';
import { type AvailabilitySnapshot, isAvailable, NO_AVAILABILITY } from './availability';
import { type ResolvedConfig, resolveConfig } from './config';
import { type CrossTab, withCrossTab } from './cross-tab';
import { MissingPinnedModelError } from './errors';
import { type AttemptEvent, createEvents, type EventEmitter, type UpgradeEvent } from './events';
import { createHealth, createSessionHealthStorage, type Health } from './health';
import type { RequiredCapabilities } from './pipeline/capability';
import { filterEligible } from './pipeline/policy';
import { rankByTier } from './pipeline/ranking';
import { createPrepare, type Prepare, type PrepareDeps, type PrepareStatus } from './prepare';
import type { RegistryEntry } from './registry';
import { createRouter, type RouterConfig } from './router';
import type { Config } from './schemas';
import { createSignal, type Signal } from './signal';
import { type ModelId, modelId } from './types/branded';

export { type AvailabilitySnapshot, NO_AVAILABILITY } from './availability';
export {
  type CrossTab,
  createBrowserCrossTab,
  createMemoryCrossTabHub,
  type MemoryCrossTabHub,
  NO_CROSS_TAB,
  withCrossTab,
} from './cross-tab';
export {
  type AttemptRecord,
  type ClassifiedError,
  classifyError,
  EmptyCandidatePoolError,
  type ErrorClass,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
  RouterError,
} from './errors';
export type { AttemptEvent, EventEmitter, UpgradeEvent } from './events';
export { type ProbeBrowserOpts, probeBrowser } from './probes/browser';
export { type CacheProbe, type CacheProbeOpts, createCacheProbe } from './probes/cache';
export { type DeviceCapabilities, NO_DEVICE, type ProbeOpts, probeDevice } from './probes/device';
export { type ModelId, modelId, modelIdOrThrow, type ProviderName } from './types/branded';

const SESSION_HEALTH_KEY = 'smart-llm:health:v1';

const NO_CAPS: RequiredCapabilities = { tools: false, json: false, vision: false, longContext: false };

export interface ControlCandidate {
  readonly id: string;
  readonly score: number;
  readonly available: boolean;
}

export interface ControlCurrent {
  readonly id: string;
  readonly provider: string;
  readonly local: boolean;
}

/**
 * Control-event payloads keyed by name. The `on()` overload type-checks
 * via a conditional indexed-access. Add a key here and the public API
 * picks up the new event without code changes.
 */
export type ControlEventMap = {
  upgrade: UpgradeEvent;
  attempt: AttemptEvent;
};

export interface Control {
  readonly status: Signal<'ready' | 'preparing'>;
  readonly current: Signal<ControlCurrent>;
  readonly progress: Signal<number | null>;
  readonly candidates: Signal<readonly ControlCandidate[]>;
  with(overrides: Partial<Config>): { model: LanguageModelV3; control: Control };
  /**
   * Subscribe to a router event:
   *   `'upgrade'`  fires when prep completes and `current` swaps
   *   `'attempt'`  fires per failover attempt (id + ok + optional error)
   */
  on<E extends keyof ControlEventMap>(event: E, handler: (e: ControlEventMap[E]) => void): () => void;
}

export interface SmartRouterOptions {
  /**
   * Pre-computed local-engine availability snapshot. Plumbed into the
   * router's pickCandidates and the initial Control snapshot so webllm
   * entries appear `available: false` until the snapshot says GPU is
   * present, the model is cached, and the model fits in gpuMaxBuffer.
   *
   * Default: NO_AVAILABILITY (no GPU, empty cache). Cloud routing is
   * unaffected — cloud entries are always available.
   */
  readonly availability?: AvailabilitySnapshot;

  /**
   * Engine loader for progressive enhancement. Called when the router
   * decides to prepare an uncached webllm target on first call. Receives
   * target id, abort signal, and a 0..1 progress callback.
   *
   * Default: triggers a tiny doGenerate() against the webllm client to
   * force WebLLM's lazy init. Progress reports 0 then 1 (no granular
   * download progress without provider-side initProgressCallback).
   * Consumers wanting real progress should provide their own loader
   * that wires through @mlc-ai/web-llm's MLCEngineConfig.
   */
  readonly loadEngine?: PrepareDeps['loadEngine'];

  /** Wall-clock budget for prep in ms. Default 60_000 per DESIGN.md§132. */
  readonly prepBudgetMs?: number;

  /**
   * Cross-tab coordination primitive. When provided, wraps the
   * loadEngine so that only one tab actually downloads a model;
   * other tabs sharing the same router config mirror the leader's
   * progress broadcasts.
   *
   * Default: undefined (single-instance behaviour). Production
   * consumers wire createBrowserCrossTab() in browser environments.
   */
  readonly crossTab?: CrossTab;
}

interface RouterCtx {
  readonly resolved: ResolvedConfig;
  readonly health: Health;
  readonly availability: AvailabilitySnapshot;
  readonly clients: ProviderClients;
  readonly events: EventEmitter;
  readonly prepare?: Prepare;
  readonly prepTarget?: RegistryEntry;
}

export function smartRouter(
  input: Config,
  opts: SmartRouterOptions = {},
): { model: LanguageModelV3; control: Control } {
  const resolved = resolveConfig(input);
  const initial = opts.availability ?? NO_AVAILABILITY;
  // Live snapshot — cachedModels is mutated when prep completes so the
  // router's next call routes to the freshly-cached entry. Shared by
  // every with() child of this router. Forward every flag from the input
  // snapshot; only cachedModels is owned-and-mutated, the rest pass through.
  const liveAvailability: AvailabilitySnapshot = {
    device: initial.device,
    cachedModels: new Set(initial.cachedModels),
    ...(initial.promptApi !== undefined && { promptApi: initial.promptApi }),
    ...(initial.transformersJs !== undefined && { transformersJs: initial.transformersJs }),
  };

  const health = createHealth({ storage: createSessionHealthStorage(SESSION_HEALTH_KEY) });
  const clients = createProviderClients(resolved);
  const events = createEvents();
  const prepTarget = pickPrepTarget(resolved.registry.byId, liveAvailability);
  const prepare = clients.webllm && prepTarget !== undefined ? buildPrepare(clients, opts) : undefined;

  if (prepare) {
    prepare.status.subscribe((s) => {
      if (s.state === 'ready') {
        const cached = liveAvailability.cachedModels;
        if (cached instanceof Set) cached.add(s.target);
      }
    });
  }

  const ctx: RouterCtx = {
    resolved,
    health,
    availability: liveAvailability,
    clients,
    events,
    ...(prepare && { prepare }),
    ...(prepTarget && { prepTarget }),
  };
  return buildModelAndControl(ctx, buildRouterConfig(resolved));
}

function buildModelAndControl(ctx: RouterCtx, config: RouterConfig): { model: LanguageModelV3; control: Control } {
  const baseModel = createRouter({
    registry: ctx.resolved.registry,
    health: ctx.health,
    availability: ctx.availability,
    events: ctx.events,
    config,
    resolveModel: (entry) => resolveModel(ctx.clients, entry),
    now: () => Date.now(),
  });
  const model = ctx.prepare && ctx.prepTarget ? wrapWithPrepTrigger(baseModel, ctx.prepare, ctx.prepTarget) : baseModel;
  const control = buildControl({
    ctx,
    config,
  });
  return { model, control };
}

function withOverrides(
  ctx: RouterCtx,
  parent: RouterConfig,
  overrides: Partial<Config>,
): { model: LanguageModelV3; control: Control } {
  const merged: RouterConfig = {
    privacy: overrides.privacy ?? parent.privacy,
    ambition: overrides.ambition ?? parent.ambition,
  };
  const pin = overrides.pin ?? parent.pin;
  if (pin !== undefined) {
    const minted = typeof pin === 'string' ? modelId(pin) : null;
    const pinId = minted && minted.isOk() ? minted.value : typeof pin === 'string' ? null : pin;
    if (pinId === null || !ctx.resolved.registry.byId.has(pinId)) {
      throw new MissingPinnedModelError(typeof pin === 'string' ? pin : String(pin));
    }
    return buildModelAndControl(ctx, { ...merged, pin: pinId });
  }
  return buildModelAndControl(ctx, merged);
}

/** Highest-quality uncached webllm entry that fits the device's GPU buffer. */
function pickPrepTarget(
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  availability: AvailabilitySnapshot,
): RegistryEntry | undefined {
  if (!availability.device.hasGPU) return undefined;
  const candidates = [...byId.values()]
    .filter((e) => e.local && e.provider === 'webllm')
    .filter((e) => !availability.cachedModels.has(e.id))
    .filter((e) => e.vramMB === null || availability.device.gpuMaxBuffer >= e.vramMB * 1024 * 1024);
  candidates.sort((a, b) => b.quality - a.quality);
  return candidates[0];
}

function buildPrepare(clients: ProviderClients, opts: SmartRouterOptions): Prepare {
  const baseLoader: PrepareDeps['loadEngine'] = opts.loadEngine ?? defaultEngineLoader(clients);
  const loader: PrepareDeps['loadEngine'] = opts.crossTab ? withCrossTab(opts.crossTab, baseLoader) : baseLoader;
  return createPrepare({
    loadEngine: loader,
    ...(opts.prepBudgetMs !== undefined && { budgetMs: opts.prepBudgetMs }),
  });
}

function defaultEngineLoader(clients: ProviderClients): PrepareDeps['loadEngine'] {
  return async (target, signal, onProgress) => {
    const client = clients.webllm;
    if (!client) throw new Error('smart-llm: webllm client missing — cannot prep');
    onProgress(0);
    const model = client(suffix(target));
    await model.doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: '.' }] }],
      abortSignal: signal,
    });
    onProgress(1);
  };
}

function wrapWithPrepTrigger(base: LanguageModelV3, prepare: Prepare, target: RegistryEntry): LanguageModelV3 {
  let triggered = false;
  const trigger = (): void => {
    if (triggered) return;
    triggered = true;
    prepare.start(target.id);
  };
  return {
    specificationVersion: base.specificationVersion,
    provider: base.provider,
    modelId: base.modelId,
    supportedUrls: base.supportedUrls,
    doGenerate: (opts) => {
      trigger();
      return base.doGenerate(opts);
    },
    doStream: (opts) => {
      trigger();
      return base.doStream(opts);
    },
  };
}

interface ProviderClients {
  anthropic?: AnthropicProvider;
  openai?: OpenAIProvider;
  webllm?: WebLLMProvider;
  promptApi?: BrowserAIProvider;
  transformersJs?: TransformersJSProvider;
}

function createProviderClients(resolved: ResolvedConfig): ProviderClients {
  const out: ProviderClients = {};
  if (resolved.providers.anthropic !== undefined) {
    out.anthropic = createAnthropic({
      apiKey: resolved.providers.anthropic.apiKey,
      ...(resolved.providers.anthropic.baseURL !== undefined && { baseURL: resolved.providers.anthropic.baseURL }),
    });
  }
  if (resolved.providers.openai !== undefined) {
    out.openai = createOpenAI({
      apiKey: resolved.providers.openai.apiKey,
      ...(resolved.providers.openai.baseURL !== undefined && { baseURL: resolved.providers.openai.baseURL }),
    });
  }
  if (resolved.providers.local === true) {
    out.webllm = createWebLLM();
    out.promptApi = createBrowserAI();
    out.transformersJs = createTransformersJS();
  }
  return out;
}

function suffix(id: ModelId): string {
  const slash = id.indexOf('/');
  return slash === -1 ? id : id.slice(slash + 1);
}

function resolveModel(clients: ProviderClients, entry: RegistryEntry): LanguageModelV3 {
  if (entry.provider === 'anthropic' && clients.anthropic) {
    return clients.anthropic(suffix(entry.id));
  }
  if (entry.provider === 'openai' && clients.openai) {
    return clients.openai(suffix(entry.id));
  }
  if (entry.provider === 'webllm' && clients.webllm) {
    return clients.webllm(suffix(entry.id));
  }
  if (entry.provider === 'prompt-api' && clients.promptApi) {
    // The Chrome Prompt API exposes a single 'text' model — suffix is
    // always 'text' per the registry catalog.
    return clients.promptApi('text');
  }
  if (entry.provider === 'transformers-js' && clients.transformersJs) {
    return clients.transformersJs(suffix(entry.id));
  }
  throw new Error(`smart-llm: no provider client wired for entry ${entry.id} (provider ${entry.provider})`);
}

function buildRouterConfig(resolved: ResolvedConfig): RouterConfig {
  const base: RouterConfig = { privacy: resolved.privacy, ambition: resolved.ambition };
  if (resolved.pin === undefined) return base;
  const minted = modelId(resolved.pin);
  return minted.isOk() ? { ...base, pin: minted.value } : base;
}

interface BuildControlDeps {
  readonly ctx: RouterCtx;
  readonly config: RouterConfig;
}

function buildControl(deps: BuildControlDeps): Control {
  const { ctx, config } = deps;
  const { resolved, health, availability, events, prepare } = ctx;
  const allEntries = [...resolved.registry.byId.values()];

  const recompute = (): { candidates: readonly ControlCandidate[]; current: ControlCurrent } => {
    const eligible = filterEligible(NO_CAPS, config, allEntries);
    const ranked = rankByTier(eligible, availability);
    const now = Date.now();
    const cs: readonly ControlCandidate[] = ranked.map((e) => ({
      id: e.id,
      score: e.quality,
      available: health.isHealthy(e.id, now) && isAvailable(e, availability),
    }));
    // Pin overrides selection — the router proceeds against a pinned
    // candidate even when policy/health would skip it. Mirror that here so
    // control.current honours the consumer's explicit choice.
    const pinned = config.pin !== undefined ? resolved.registry.byId.get(config.pin) : undefined;
    const choice =
      pinned ?? ranked.find((e) => health.isHealthy(e.id, now) && isAvailable(e, availability)) ?? ranked[0];
    if (!choice) {
      throw new Error(
        'smart-llm: no eligible entries for the configured registry (resolveConfig should have caught this)',
      );
    }
    return {
      candidates: cs,
      current: { id: choice.id, provider: choice.provider, local: choice.local },
    };
  };

  const initial = recompute();
  const status = createSignal<'ready' | 'preparing'>('ready');
  const current = createSignal<ControlCurrent>(initial.current);
  const progress = createSignal<number | null>(null);
  const candidates = createSignal<readonly ControlCandidate[]>(initial.candidates);

  const refresh = (): void => {
    const next = recompute();
    candidates.set(next.candidates);
  };
  health.onChange(refresh);

  if (prepare) wirePrepareIntoControl(prepare, resolved.registry.byId, status, current, progress, events, refresh);

  // EventEmitter's `on(event, handler)` is already typed via a generic
  // keyof EventMap → conditional payload, so we delegate directly.
  const on = <E extends keyof ControlEventMap>(event: E, handler: (e: ControlEventMap[E]) => void): (() => void) =>
    events.on(event, handler);

  return {
    status,
    current,
    progress,
    candidates,
    on,
    with: (overrides) => withOverrides(ctx, config, overrides),
  };
}

function wirePrepareIntoControl(
  prepare: Prepare,
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  status: ReturnType<typeof createSignal<'ready' | 'preparing'>>,
  current: ReturnType<typeof createSignal<ControlCurrent>>,
  progress: ReturnType<typeof createSignal<number | null>>,
  events: EventEmitter,
  refresh: () => void,
): void {
  prepare.status.subscribe((s: PrepareStatus) => {
    if (s.state === 'preparing') {
      status.set('preparing');
      progress.set(s.progress);
      return;
    }
    if (s.state === 'ready') {
      const target = byId.get(s.target);
      if (target) {
        const from = current.get();
        const to: ControlCurrent = { id: target.id, provider: target.provider, local: target.local };
        current.set(to);
        events.emitUpgrade({ from: from.id, to: to.id });
      }
      status.set('ready');
      progress.set(null);
      refresh();
      return;
    }
    if (s.state === 'downgraded') {
      status.set('ready');
      progress.set(null);
      refresh();
    }
  });
}
