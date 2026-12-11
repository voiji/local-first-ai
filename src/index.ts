import { type LanguageModelV4, type LanguageModelV4CallOptions, LoadSettingError } from '@ai-sdk/provider';
import { CLOUD_ADAPTERS } from './adapters';
import { buildContextOf } from './adapters/build-context';
import { isLocalEngineId, promptApiRowFor, takesWorker } from './adapters/local-catalogs';
import type { BuildContext, LanguageModelBuilder, LocalAdapterId, LocalEngines } from './adapters/types';
import { type AvailabilitySnapshot, canLoad, isAvailable, NO_AVAILABILITY } from './availability';
import { parseConfig, type ResolvedConfig, refuseUnknownConfigKeys, refuseUnknownKey, resolveConfig } from './config';
import { type CrossTab, withCrossTab } from './cross-tab';
import { addConnectionChangeListener, getNavigatorConnection } from './dom-glue';
import {
  classifyError,
  InvalidConfigError,
  InvalidProviderConfigError,
  isLocalRefusal,
  LocalEngineUnusableError,
} from './errors';
import {
  type AttemptAbortedEvent,
  type AttemptEvent,
  type AttemptStartEvent,
  type CallSlowEvent,
  type CallStalledEvent,
  type CapabilityMismatchEvent,
  createEvents,
  type EventEmitter,
  type PrepDeferredEvent,
  type PrepErrorEvent,
  type PrepSlowEvent,
  type UpgradeEvent,
} from './events';
import { createHealth, createSessionHealthStorage, createSlowMarks, type Health, type SlowMarks } from './health';
import { fitsMemoryBudget, PAGE_LOADED_MODELS } from './memory-budget';
import { NO_CAPS } from './pipeline/constants';
import { filterEligible, isBelowLocalFloor, type ScoreFn } from './pipeline/policy';
import { moveOf, rankByTier, slowLast } from './pipeline/ranking';
import { pickPrepTargets } from './prep-targets';
import { warmUpLoader, wrapWithPrepTrigger } from './prep-trigger';
import { createPrepare, type Prepare, type PrepareDeps, type PrepareStatus } from './prepare';
import { type RankContext, resolveScore } from './quality';
import type { Registry, RegistryEntry } from './registry';
import { createRoutingModel, DEFAULT_LOCAL_STALL_MS, type RouterConfig, type RouterDeps } from './router';
import { CONFIG_KEYS, type Config } from './schemas';
import { createSignal, reportListenerError, type Signal } from './signal';
import { timerOf } from './streaming';
import { type ModelId, modelId } from './types/branded';

export type { LocalEngine, LocalEngineId } from './adapters/types';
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
  BuiltInModelNotReadyError,
  type ClassifiedError,
  classifyError,
  EmptyCandidatePoolError,
  type ErrorClass,
  FailedFinishError,
  type FloorHold,
  InvalidConfigError,
  InvalidProviderConfigError,
  type LocalCallPhase,
  LocalCallSlowError,
  LocalCallStalledError,
  LocalEngineHeldError,
  LocalEnginePackageError,
  LocalEngineRuntimeError,
  LocalEngineUnusableError,
  LocalMemoryBudgetError,
  LocalWorkerHeldError,
  MissingPinnedModelError,
  NoProvidersError,
  RouterError,
} from './errors';
export type {
  AttemptAbortedEvent,
  AttemptEvent,
  AttemptStartEvent,
  CallSlowEvent,
  CallStalledEvent,
  CapabilityMismatchEvent,
  EventEmitter,
  PrepDeferredEvent,
  PrepErrorEvent,
  PrepSlowEvent,
  UpgradeEvent,
} from './events';
export type { LoadedModel, LoadedModels } from './memory-budget';
export type { RequiredCapabilities } from './pipeline/capability';
export { DEFAULT_MIN_LOCAL_QUALITY } from './pipeline/constants';
export type { DropReason } from './pipeline/policy';
export { allWebllmSuffixes, type ProbeBrowserOpts, probeBrowser } from './probes/browser';
export {
  type DeviceCapabilities,
  NO_DEVICE,
  type ProbeOpts,
  probeDevice,
  WEBLLM_GPU_REQUIREMENTS,
  type WebllmGpuBlock,
  type WebllmGpuFeature,
  type WebllmGpuFeatureBlock,
  type WebllmGpuLimit,
  type WebllmGpuLimitBlock,
} from './probes/device';
export type { QualityConfig, QualityFn, RankContext } from './quality';
export type { QualitySource, RegistryEntry } from './registry';
export { DEFAULT_LOCAL_STALL_MS, DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND } from './router';
export type { Config, ProviderApiConfig, ProviderErrorShape } from './schemas';
export type { Signal } from './signal';
export { type ModelId, modelId, modelIdOrThrow, type ProviderName } from './types/branded';

const SESSION_HEALTH_KEY = 'local-first-ai:health:v1';

export interface ControlCandidate {
  readonly id: string;
  readonly score: number;
  readonly available: boolean;
}

export interface ControlCurrent {
  readonly id: string;
  readonly provider: string;
  readonly local: boolean;
  /**
   * `true` when the live model itself cannot serve right now: it is not
   * healthy, or not immediately servable (isAvailable). Either it needs a
   * download (`canLoad` fallback), or it is in a health cooldown, or the
   * device can load nothing and we're at the last-resort highest-rank pick.
   * A pinned model is judged the same way, on its own state.
   * Consumers can use this to surface a "downloading…" state, prompt
   * the user to add a cloud key, or explicitly call `control.warm()`.
   */
  readonly degraded: boolean;
  /**
   * `true` when the live model is a local model whose score is below the
   * `minLocalQuality` floor. The router serves such a model in two cases:
   * no cloud model is eligible (no cloud provider, or `privacy: 'local'`),
   * or the model is pinned. An interface can warn that answers come from a
   * weak model. Always `false` for a cloud model, and with the floor at 0.
   *
   * Known limit: `current` is computed outside any call, with no capability
   * required. One call can disagree with it in two cases. A `quality`
   * function that reads `ctx.required` gives the model another score for
   * that call. A call that needs a capability no cloud model has leaves no
   * eligible cloud model, so the floor drops nothing for that call and a
   * local model below the floor serves it while `current` names a cloud
   * model.
   */
  readonly belowFloor: boolean;
}

/**
 * Control-event payloads keyed by name. The `on()` overload type-checks
 * via a conditional indexed-access. Add a key here and the public API
 * picks up the new event without code changes.
 */
export type ControlEventMap = {
  upgrade: UpgradeEvent;
  attempt: AttemptEvent;
  'attempt-start': AttemptStartEvent;
  'attempt-aborted': AttemptAbortedEvent;
  'call-stalled': CallStalledEvent;
  'call-slow': CallSlowEvent;
  'prep-error': PrepErrorEvent;
  'prep-deferred': PrepDeferredEvent;
  'prep-slow': PrepSlowEvent;
  'capability-mismatch': CapabilityMismatchEvent;
};

/** A local model that was measured below the speed floor on this device. */
export interface ControlSlowModel {
  readonly id: string;
  /** The speed that was measured, in tokens per second. */
  readonly tokensPerSecond: number;
}

export interface Control {
  readonly status: Signal<'ready' | 'preparing'>;
  readonly current: Signal<ControlCurrent>;
  readonly progress: Signal<number | null>;
  readonly candidates: Signal<readonly ControlCandidate[]>;
  /**
   * The local models that are marked slow: a call measured them below
   * `minLocalTokensPerSecond`. Empty until that happens. A slow model ranks
   * after every model that is not slow, in `candidates` and in every call, and
   * still serves when no other model can. A mark lasts until the page reloads.
   * Every `with()` child of one router shares the marks. An interface can tell
   * the user that the device is too slow for a model.
   */
  readonly slow: Signal<readonly ControlSlowModel[]>;
  with(overrides: Partial<Config>): { model: LanguageModelV4; control: Control };
  /**
   * Trigger the background prep download immediately. Bypasses the
   * `prep` setting — `warm()` is the explicit consumer-driven
   * trigger, so it starts prep right away even when prep mode is
   * `'sequential'` (which would otherwise defer prep until the first
   * call settles). Idempotent — repeated calls do nothing once prep
   * has started. No-op when no prep target was selected (everything
   * already cached, the device can't load any uncached entry, or
   * `prep: 'off'`).
   */
  warm(): void;
  /**
   * Subscribe to a router event:
   *   `'upgrade'`       fires when prep completes and `current` swaps
   *   `'attempt'`       fires per failover attempt (id + ok + optional error)
   *   `'attempt-start'` fires when an attempt starts, before the model is asked
   *                     (id). One `'attempt'` or one `'attempt-aborted'` closes it.
   *   `'attempt-aborted'` fires when the caller's abort ends an attempt (id +
   *                     reason). No `'attempt'` follows for that attempt.
   *   `'call-stalled'`  fires when a local engine was silent for the stall limit
   *                     (id + phase + silent ms). The router moves on if another
   *                     model can serve. Otherwise the call waits, and the event
   *                     repeats after each further limit. See `localStallMs`.
   *   `'call-slow'`     fires once per call when a local model wrote fewer
   *                     tokens per second than `minLocalTokensPerSecond`
   *                     (id + estimated speed). The model is in `slow` from then on.
   *   `'prep-error'`    fires per prep-target failure (id + classified error +
   *                     `final` flag). When `final: true` the prep rotation
   *                     driver has exhausted its candidate list.
   *   `'prep-deferred'` fires once when sequential prep mode defers prep until
   *                     the first call settles. Lets a UI show "prep will start
   *                     after this call" instead of an inaccurate "downloading".
   *                     Also fires once, with `reason: 'network'`, when a slow
   *                     connection switched prep off at construction. That one
   *                     is delivered a microtask after `createRouter()` returns:
   *                     subscribe in the same tick to receive it. Events are
   *                     not replayed to a later subscriber. Fires with
   *                     `reason: 'memory'` when a preparation was about to
   *                     start and its target no longer fits the memory that
   *                     the loaded models leave. Nothing is loaded then.
   *   `'prep-slow'`     fires once per preparation, when the load still runs
   *                     after `prep.budgetMs` (target + elapsed ms). The load
   *                     goes on. `'upgrade'` follows when it ends, at any time.
   */
  on<E extends keyof ControlEventMap>(event: E, handler: (e: ControlEventMap[E]) => void): () => void;
}

export interface PrepConfig {
  readonly mode?: 'sequential' | 'concurrent' | 'off';
  /**
   * Time after which a preparation that still loads fires `'prep-slow'`.
   * Default 60_000. It stops nothing: the load goes on, and the model
   * serves when the load ends.
   */
  readonly budgetMs?: number;
  /** Auto-skip prep on slow connections (default true). */
  readonly respectsConnection?: boolean;
}

export interface RouterOptions {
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
   * target id, abort signal, and a 0..1 progress callback. The signal
   * aborts when the connection turns constrained during the load, and
   * never because of `prep.budgetMs`.
   *
   * Default: one generation of one output token on the local model. The
   * adapter loads the model before it. Progress reports 0, then the
   * download fractions of the provider as they rise, then 1 when the
   * model is ready.
   */
  readonly loadEngine?: PrepareDeps['loadEngine'];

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

  /**
   * Background-prep behavior. Polymorphic:
   *
   *   String shorthand (mode only):
   *     `'sequential'` (default) — prep starts only AFTER the first
   *       `doGenerate` / `doStream` settles. Avoids competing with the
   *       active call for bandwidth + RAM on constrained devices.
   *     `'concurrent'` — prep starts immediately on the first call.
   *       Trades bandwidth/memory for a faster upgrade.
   *     `'off'` — prep disabled. `control.warm()` becomes a no-op.
   *       The warm-up of the built-in model is off too: a call that
   *       goes to it waits for its first session.
   *
   *   Object form (power-user / test escape hatch):
   *     `{ mode?, budgetMs?, respectsConnection? }`
   *       budgetMs — time after which a preparation that still loads
   *         fires `'prep-slow'`. Default 60_000. It stops nothing: a
   *         load cannot be stopped, so it goes on and the model serves
   *         when it ends.
   *       respectsConnection — auto-skip prep when the browser reports
   *         `effectiveType` of `'2g'`/`'slow-2g'`/`'3g'` or
   *         `saveData === true`. Default `true`. Treats prep as
   *         `'off'` for the session and emits `'prep-deferred'`
   *         with `reason: 'network'` once at init. Set `false` for
   *         desktop apps that vet their own connection.
   */
  readonly prep?: 'sequential' | 'concurrent' | 'off' | PrepConfig;

  /**
   * Web Workers for off-main-thread local inference, keyed by adapter
   * id. Currently honored:
   *
   *   `'transformers-js'` — forwarded to
   *     `TransformersJSModelSettings.worker`. Critical on no-WebGPU
   *     browsers (Android Kiwi, Firefox without WebGPU, etc.) where
   *     ONNX falls back to single-thread WASM that otherwise
   *     monopolizes the main thread for the full generation.
   *
   *   `'webllm'` — forwarded to `WebLLMSettings.worker`. Useful even
   *     with WebGPU; keeps the main thread free during shader compile
   *     stalls and long token generations.
   *
   * Each adapter requires its own Worker constructed from its own
   * handler script (`TransformersJSWorkerHandler` /
   * `WebWorkerMLCEngineHandler`); they are NOT interchangeable.
   * `'prompt-api'` takes no Worker: Chrome runs Gemini Nano in its own
   * process. The type has no `'prompt-api'` key, and from JavaScript one
   * throws `InvalidConfigError` at construction.
   *
   * A Worker runs one model per page. Once a Worker of an engine holds
   * a model, every other model of that engine is refused with
   * `LocalWorkerHeldError` until the page reloads.
   *
   * A Worker for an engine that is not in `providers.local` throws
   * `InvalidConfigError` at construction.
   */
  readonly localWorkers?: Readonly<Partial<Record<LocalAdapterId, Worker>>>;

  /**
   * Test seam. Not part of the public surface, and it can change in any
   * release. `clock` is the clock and the timer of the router and of a
   * preparation, and the clock of `control`. Absent: `Date.now` and the
   * `setTimeout` of the page.
   */
  readonly internals?: {
    readonly clock?: Pick<RouterDeps, 'now' | 'setTimer'>;
  };
}

/**
 * The keys that `createRouter()` takes in its options, one entry per key of
 * `RouterOptions`. The mapped type makes the list name every key: a key added
 * to `RouterOptions` is a compile error here until it is listed, and a key
 * listed here that the interface lacks is one too. Only the keys are read, so
 * each value is `null`: a value that means nothing gives a mutant nothing to flip.
 */
const ROUTER_OPTION_ENTRIES: { readonly [K in keyof RouterOptions]-?: null } = {
  availability: null,
  loadEngine: null,
  crossTab: null,
  prep: null,
  localWorkers: null,
  internals: null,
};
const ROUTER_OPTION_KEYS: readonly string[] = Object.keys(ROUTER_OPTION_ENTRIES);

/**
 * Every `Config` field a child may override, each one present. The mapped
 * type makes `childConfig` name every field: a field added to `Config` is a
 * compile error there until it is carried into children.
 */
type OverridableFields = { [K in Exclude<keyof Config, 'providers'>]-?: Config[K] | undefined };

/**
 * The configuration of a child, as a caller would write it: the parent's
 * with the overrides on top. An override that is `undefined` keeps the
 * parent's value; `Partial<Config>` has no "delete" semantic. `providers`
 * always stays the parent's.
 */
function childConfig(parent: Config, overrides: Partial<Config>): Config {
  const fields: OverridableFields = {
    privacy: overrides.privacy ?? parent.privacy,
    costCeiling: overrides.costCeiling ?? parent.costCeiling,
    localPreference: overrides.localPreference ?? parent.localPreference,
    costPreference: overrides.costPreference ?? parent.costPreference,
    pin: overrides.pin ?? parent.pin,
    quality: overrides.quality ?? parent.quality,
    minLocalQuality: overrides.minLocalQuality ?? parent.minLocalQuality,
    localStallMs: overrides.localStallMs ?? parent.localStallMs,
    minLocalTokensPerSecond: overrides.minLocalTokensPerSecond ?? parent.minLocalTokensPerSecond,
  };
  return {
    providers: parent.providers,
    ...(fields.privacy !== undefined && { privacy: fields.privacy }),
    ...(fields.costCeiling !== undefined && { costCeiling: fields.costCeiling }),
    ...(fields.localPreference !== undefined && { localPreference: fields.localPreference }),
    ...(fields.costPreference !== undefined && { costPreference: fields.costPreference }),
    ...(fields.pin !== undefined && { pin: fields.pin }),
    ...(fields.quality !== undefined && { quality: fields.quality }),
    ...(fields.minLocalQuality !== undefined && { minLocalQuality: fields.minLocalQuality }),
    ...(fields.localStallMs !== undefined && { localStallMs: fields.localStallMs }),
    ...(fields.minLocalTokensPerSecond !== undefined && { minLocalTokensPerSecond: fields.minLocalTokensPerSecond }),
  };
}

/**
 * The caller's configuration as it is right now, in objects of our own.
 * The schema's parse builds a new object at every level (the configuration,
 * `providers`, a per-provider object and its `headers`, the list of `local`,
 * the record form of `quality`) and keeps functions (`fetch`, `quality`) and
 * the engines in `local` by reference. A router and its `with()` children read this
 * copy only, so a later change to the caller's object reaches neither.
 *
 * An input the schema rejects is returned as it is: `resolveConfig` then
 * refuses it with the public error class.
 */
function snapshotConfig(input: Config): Config {
  // Before the parse, which would drop an unknown key with no error.
  refuseUnknownConfigKeys(input);
  const parsed = parseConfig(input);
  return parsed.success ? parsed.output : input;
}

/**
 * `resolved` with the row of the Prompt API that fits the browser of the
 * snapshot (`promptApiRowFor`): the row of Google Chrome, with its measured
 * number, when the device probe identified Google Chrome, else the row of the
 * catalog. Each browser serves its own built-in model under the one id, and
 * only Gemini Nano in Google Chrome was measured. Every reader of the router
 * (policy and its floor, the ranking, the preparation targets, `control` and
 * each `with()` child, which shares `ctx.resolved`) then reads one row with
 * one number. A registry with no Prompt API row keeps its rows.
 *
 * `byId` is built from the swapped `byProvider`, so the two maps hold the
 * same rows. `buildRegistry` puts the rows of `byId` in the order of
 * `byProvider`, and the ranking is a stable sort, so that order stays.
 */
function forThisBrowser(resolved: ResolvedConfig, availability: AvailabilitySnapshot): ResolvedConfig {
  const row = promptApiRowFor(availability.device.browserBrand);
  const swap = (e: RegistryEntry): RegistryEntry => (e.id === row.id ? row : e);
  const byProvider = new Map([...resolved.registry.byProvider].map(([p, rows]) => [p, rows.map(swap)]));
  const byId = new Map([...byProvider.values()].flat().map((e) => [e.id, e]));
  const registry: Registry = { byId, byProvider };
  return { ...resolved, registry };
}

interface RouterCtx {
  readonly resolved: ResolvedConfig;
  readonly health: Health;
  readonly slow: SlowMarks;
  readonly availability: AvailabilitySnapshot;
  readonly builders: Builders;
  readonly events: EventEmitter;
  readonly prepare?: Prepare;
  readonly prepTarget?: RegistryEntry;
  readonly prepMode: 'sequential' | 'concurrent' | 'off';
  readonly workers?: Readonly<Partial<Record<LocalAdapterId, Worker>>>;
  readonly clock: Pick<RouterDeps, 'now' | 'setTimer'>;
  readonly warmUp?: WarmUp;
}

/**
 * `true` when the browser reports the user is on a constrained
 * connection — 2g/slow-2g/3g effective type, or saveData explicitly
 * toggled on. Returns `false` on browsers without
 * `navigator.connection` (Safari, Firefox) so they don't accidentally
 * skip prep without a signal.
 */
function isNetworkConstrained(): boolean {
  const conn = getNavigatorConnection();
  if (conn.isErr()) return false;
  const { effectiveType, saveData } = conn.value;
  if (saveData === true) return true;
  return effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g';
}

interface ResolvedPrep {
  readonly mode: 'sequential' | 'concurrent' | 'off';
  readonly budgetMs?: number;
  readonly respectsConnection: boolean;
}

/**
 * Normalize the polymorphic `prep` option to a single internal shape.
 *
 *   undefined          → { mode: 'sequential', respectsConnection: true }
 *   'off'              → { mode: 'off', respectsConnection: true }
 *   { mode: 'off' }    → { mode: 'off', respectsConnection: true }
 *   { budgetMs: 1000 } → { mode: 'sequential', budgetMs: 1000, respectsConnection: true }
 */
function normalizePrep(input: RouterOptions['prep']): ResolvedPrep {
  if (input === undefined) return { mode: 'sequential', respectsConnection: true };
  if (input === 'sequential' || input === 'concurrent' || input === 'off')
    return { mode: input, respectsConnection: true };
  const mode = input.mode ?? 'sequential';
  const respectsConnection = input.respectsConnection ?? true;
  return {
    mode,
    respectsConnection,
    ...(input.budgetMs !== undefined && { budgetMs: input.budgetMs }),
  };
}

/**
 * Refuses a setup where the application stated a local intent that the
 * engines it passed cannot meet. A throw at construction, and no event: it is
 * a programming error, the same on every device, and the application holds no
 * listener yet.
 *
 *   - The snapshot came from `probeBrowser` (it names `probedEngines`) and did
 *     not ask an engine of `providers.local`. It then says nothing true about
 *     that engine: not supported, nothing cached.
 *   - `localWorkers` gives a Worker to an engine that is not in
 *     `providers.local`, under a key that names no engine, or to an engine
 *     that takes no Worker (`prompt-api`). Nothing would ever use it.
 *
 * A snapshot built by hand has no `probedEngines`, and is not checked.
 */
function assertLocalWiring(local: LocalEngines, opts: RouterOptions): void {
  const probed = opts.availability?.probedEngines;
  if (probed !== undefined) {
    for (const id of local.keys()) {
      if (!probed.has(id)) {
        throw new InvalidProviderConfigError(
          'local',
          `the engine '${id}' is in providers.local, and the availability snapshot came from probeBrowser without it. Pass the same list to probeBrowser({ local }).`,
        );
      }
    }
  }
  for (const [id, worker] of Object.entries(opts.localWorkers ?? {})) {
    if (worker === undefined) continue;
    // Before the check of providers.local: passing the engine would not make its Worker usable.
    if (isLocalEngineId(id) && !takesWorker(id)) {
      throw new InvalidConfigError(
        'localWorkers',
        `a Worker is given for the engine '${id}', which takes no Worker. Drop the Worker.`,
      );
    }
    if (!(isLocalEngineId(id) && local.has(id))) {
      throw new InvalidConfigError(
        'localWorkers',
        `a Worker is given for the engine '${id}', which is not in providers.local. Pass the engine in providers.local, or drop the Worker.`,
      );
    }
  }
}

export function createRouter(input: Config, opts: RouterOptions = {}): { model: LanguageModelV4; control: Control } {
  const written = snapshotConfig(input);
  const initial = opts.availability ?? NO_AVAILABILITY;
  const resolved = forThisBrowser(resolveConfig(written), initial);
  refuseUnknownKey(opts, ROUTER_OPTION_KEYS);
  assertLocalWiring(resolved.localEngines, opts);
  // Live snapshot — cachedModels is mutated when prep completes so the
  // router's next call routes to the freshly-cached entry. Shared by
  // every with() child of this router. Forward every flag from the input
  // snapshot; only cachedModels is owned-and-mutated, the rest pass through.
  const liveAvailability: AvailabilitySnapshot = {
    device: initial.device,
    cachedModels: new Set(initial.cachedModels),
    ...(initial.promptApi !== undefined && { promptApi: initial.promptApi }),
    ...(initial.transformersJs !== undefined && { transformersJs: initial.transformersJs }),
    // A live view: the adapters add a model when its load starts.
    loadedModels: initial.loadedModels ?? PAGE_LOADED_MODELS.view,
  };

  const health = createHealth({ storage: createSessionHealthStorage(SESSION_HEALTH_KEY) });
  const clock = opts.internals?.clock ?? { now: () => Date.now() };
  const builders = createBuilders(resolved);
  const events = createEvents();
  // The preparation targets follow the root configuration: its policy, its
  // floor, and its `quality` override resolved outside any one call.
  const rootConfig = buildRouterConfig(resolved);
  const rootScore: ScoreFn = (e) =>
    resolveScore(e, { required: NO_CAPS, availability: liveAvailability }, rootConfig.quality);
  const prepTargets = pickPrepTargets(
    resolved.registry.byId,
    liveAvailability,
    rootConfig,
    rootScore,
    resolved.localEngines,
  ).filter((e) => builders.has(e.provider));
  const prepTarget = prepTargets[0];
  const prepBuildCtx = buildContextOf(liveAvailability.device, opts.localWorkers);
  const prepCfg = normalizePrep(opts.prep);
  const declaredPrepMode = prepCfg.mode;
  const respectsConnection = prepCfg.respectsConnection;
  // Connection-aware gate: when the browser reports a constrained
  // network and the consumer hasn't opted out, treat prepMode as
  // 'off' for this session. Emit prep-deferred(reason: 'network')
  // so a UI can explain the skip rather than show a stuck
  // "preparing…" indicator.
  const networkConstrained = respectsConnection && isNetworkConstrained();
  const prepMode: 'sequential' | 'concurrent' | 'off' = networkConstrained ? 'off' : declaredPrepMode;
  if (networkConstrained && prepTarget !== undefined && declaredPrepMode !== 'off') {
    // One microtask later, not now: the caller does not hold `control`
    // until createRouter() returns, and events are not replayed. A listener
    // attached in the same tick as the createRouter() call receives this.
    const deferred: PrepDeferredEvent = { target: prepTarget.id, reason: 'network' };
    queueMicrotask(() => events.emitPrepDeferred(deferred));
  }
  const prepare =
    prepMode !== 'off' && prepTarget !== undefined
      ? checkMemoryAtStart(
          buildPrepare(builders, resolved.registry.byId, opts, prepBuildCtx, prepCfg, events),
          resolved.registry.byId,
          liveAvailability,
          events,
        )
      : undefined;

  if (prepare && respectsConnection && prepTarget !== undefined) {
    // Mid-session connection downgrade: if the user toggles Data
    // Saver (or the browser otherwise re-classifies the link as
    // constrained) while a prep download is in flight, abort it and
    // signal the UI. The init-time gate (line above) only fires
    // once; without this listener a slow-2g flip would let a 2 GB
    // download keep streaming. Subscription is process-lifetime —
    // createRouter has no dispose API today; treated as singleton.
    const unsub = addConnectionChangeListener(() => {
      if (!isNetworkConstrained()) return;
      if (prepare.status.get().state !== 'preparing') return;
      prepare.abort();
      events.emitPrepDeferred({ target: prepTarget.id, reason: 'network' });
    });
    // Listener handle intentionally discarded — process-lifetime
    // subscription. Result.unwrapOr-style: ignore err('unavailable')
    // on Safari/Firefox / Bun where navigator.connection is absent.
    void unsub;
  }

  if (prepare) {
    const tried = new Set<ModelId>();
    prepare.status.subscribe((s) => {
      if (s.state === 'ready') {
        const cached = liveAvailability.cachedModels;
        if (cached instanceof Set) cached.add(s.target);
        return;
      }
      if (s.state !== 'downgraded' || s.reason !== 'error' || s.error === undefined) return;
      const failedId = s.target;
      tried.add(failedId);
      // The same rule as the router (`failedAttempt`): a refusal says the
      // model cannot run in this page, not that it is broken, so it marks no
      // health. An engine that is unusable refuses every one of its models,
      // so its other targets are not started: one event reports the engine.
      if (!isLocalRefusal(s.error.cause)) {
        health.mark(failedId, s.error.kind, clock.now());
      } else if (s.error.cause instanceof LocalEngineUnusableError) {
        const engine = prepTargets.find((e) => e.id === failedId)?.provider;
        for (const e of prepTargets) if (e.provider === engine) tried.add(e.id);
      }
      const now = clock.now();
      // The next target must also fit the memory that the loaded models leave
      // now, as the start checks (`checkMemoryAtStart`). So `final` is true when
      // nothing that can start is left.
      const next = prepTargets.find(
        (e) => !tried.has(e.id) && health.isHealthy(e.id, now) && fitsMemoryBudget(e, liveAvailability),
      );
      events.emitPrepError({ id: failedId, error: s.error, final: next === undefined });
      if (next !== undefined) {
        prepare.start(next.id);
        return;
      }
      prepare.exhaust();
    });
  }

  // `prep: 'off'` turns every background task off, the warm-up included. The
  // mode is the declared one: a constrained connection turns the download off,
  // not the warm-up, which downloads nothing.
  // The root makes the warm-up, and `with()` takes no `prep`: a child shares
  // the root's warm-up, or its absence, through `ctx`.
  const warmUp =
    declaredPrepMode === 'off'
      ? undefined
      : startWarmUp(
          resolved,
          liveAvailability,
          rootConfig,
          rootScore,
          (e) => resolveModel(builders, e, prepBuildCtx),
          events,
          health,
          clock,
        );

  const ctx: RouterCtx = {
    resolved,
    health,
    slow: createSlowMarks(),
    availability: liveAvailability,
    builders,
    events,
    clock,
    prepMode,
    ...(prepare && { prepare }),
    ...(prepTarget && { prepTarget }),
    ...(opts.localWorkers && { workers: opts.localWorkers }),
    ...(warmUp && { warmUp }),
  };
  return buildModelAndControl(ctx, rootConfig, written);
}

function buildModelAndControl(
  ctx: RouterCtx,
  config: RouterConfig,
  raw: Config,
): { model: LanguageModelV4; control: Control } {
  const buildCtx = buildContextOf(ctx.availability.device, ctx.workers);
  const baseModel = createRoutingModel({
    registry: ctx.resolved.registry,
    health: ctx.health,
    slow: ctx.slow,
    availability: ctx.availability,
    local: ctx.resolved.localEngines,
    events: ctx.events,
    config,
    resolveModel: (entry) => resolveModel(ctx.builders, entry, buildCtx),
    ...ctx.clock,
    ...(ctx.warmUp && { cold: ctx.warmUp.cold }),
  });
  const routed = waitForWarmUpOfPin(askBuiltInsBeforeEachCall(baseModel, ctx), ctx.warmUp, config.pin);
  const model =
    ctx.prepare && ctx.prepTarget && ctx.prepMode !== 'off'
      ? wrapWithPrepTrigger(routed, ctx.prepare, ctx.prepTarget, ctx.prepMode, ctx.events)
      : routed;
  const control = buildControl({
    ctx,
    config,
    raw,
  });
  return { model, control };
}

/**
 * `model`, with a question to the built-in engines before each call. A
 * built-in model can go away after the probe: its engine then refuses the
 * call and remembers it, and reads its rows as unable to serve. While the
 * snapshot offers the model (`promptApi`) and the engine reads a row so, the
 * engine is asked again (`isSupported`) before the call routes. If the model
 * is back, the call can go to it.
 *
 * The cost: no question while the model is ready (the engine asks at the call
 * itself), one per call while it is away, none when the snapshot says
 * `false`. A question that rejects or throws leaves the engine as it reads,
 * so the call routes without the model.
 */
function askBuiltInsBeforeEachCall(model: LanguageModelV4, ctx: RouterCtx): LanguageModelV4 {
  const av = ctx.availability;
  const rows = [...ctx.resolved.registry.byId.values()];
  const askAgain = async (): Promise<void> => {
    if (av.promptApi !== true) return;
    const away = [...ctx.resolved.localEngines.values()].filter(
      (engine) => engine.builtIn && rows.some((e) => e.provider === engine.id && !engine.isEntryAvailable(e, av)),
    );
    // The answer is not read: an engine keeps what it learns. `allSettled`
    // waits for every question and rejects for none, and the `async`
    // function turns an `isSupported` that throws instead of returning a
    // promise into a rejection.
    await Promise.allSettled(away.map(async (engine) => engine.isSupported()));
  };
  return {
    ...model,
    doGenerate: async (options) => {
      await askAgain();
      return model.doGenerate(options);
    },
    doStream: async (options) => {
      await askAgain();
      return model.doStream(options);
    },
  };
}

/**
 * The warm-up of the built-in model, for a router with a cloud model. In
 * Chrome, the first session of Gemini Nano after Chrome starts takes about
 * 13 s to open (`LanguageModel.create()`), and later ones take milliseconds
 * (docs/lanes/nano-warm.md). So the router runs the preparation loader
 * (`warmUpLoader`) on the built-in model when it is made, and calls do not
 * wait for it: while the model is cold, a call puts it after every other
 * model that serves now (`RouterDeps.cold`), and the control reads it as not
 * serving. When the warm-up ends well, each control reads the ranking again,
 * so `control.current` moves to the model and `upgrade` fires.
 *
 * It starts only when the snapshot offers the built-in model, which means
 * Chrome reported `available`, so it asks for no download. With no eligible
 * cloud model there is nothing better to answer meanwhile, so no warm-up
 * starts and a call waits for the model, as before. Nor does one start for a
 * router pinned to another model: it never calls this one. Nor does one start
 * when the page passes `prep: 'off'`: the first call then goes to the model
 * and waits for its first session, as before. A constrained connection turns
 * the download off, not the warm-up, which downloads nothing.
 *
 * A warm-up that fails fires `prep-error` (`final: true`, it is not tried
 * again), and the model is no longer cold. The failure follows the rule of a
 * failed preparation. A refusal (`isLocalRefusal`) marks no health: it takes
 * the model away until Chrome reports it `available` again
 * (`askBuiltInsBeforeEachCall`). Another failure marks the health of the
 * model before the controls read the ranking again, so the cloud answers
 * until the cooldown ends, and no `upgrade` fires at the failure.
 *
 * A warm-up that still runs after `WARM_UP_LIMIT_MS` fires `prep-slow`, once,
 * as a preparation that loads too long does. It is not stopped, and the model
 * stays cold until it ends. But `ended` settles then, so a call pinned to the
 * model waits no longer and opens its own session.
 *
 * The model of the warm-up stays in `held` for the life of the router, and
 * `@browser-ai/core` keeps the session that the warm-up opened on it. Chrome
 * unloads the built-in model between 15 s and 75 s after its last session
 * closes, and then the next session takes as long as the first. With one
 * session held, a new session after 75 s took 4 ms. A call cannot use that
 * session: `@browser-ai/core` makes a session with the system prompt of its
 * first call and keeps it, and the session keeps the turn of the warm-up. So
 * each call opens its own session, which takes milliseconds once the model
 * is warm.
 */
interface WarmUp {
  /** The built-in row that warms up. */
  readonly entry: RegistryEntry;
  /** True for `entry` until its warm-up ends, well or not. */
  readonly cold: (entry: RegistryEntry) => boolean;
  /** Settles when the warm-up ends, well or not, or at its time limit. It never rejects. */
  readonly ended: Promise<void>;
  /** Runs `listener` when the warm-up ends, well or not. */
  readonly onWarm: (listener: () => void) => void;
  /** The model of the warm-up, once it is built. Nothing reads it: it keeps the session open. */
  readonly held: { model?: LanguageModelV4 };
}

/**
 * The time after which a warm-up that still runs fires `prep-slow`, and calls
 * pinned to the model stop waiting for it. The same time as the stall limit
 * of a local call and the budget of a preparation.
 */
const WARM_UP_LIMIT_MS = DEFAULT_LOCAL_STALL_MS;

function startWarmUp(
  resolved: ResolvedConfig,
  availability: AvailabilitySnapshot,
  config: RouterConfig,
  score: ScoreFn,
  modelFor: (entry: RegistryEntry) => LanguageModelV4,
  events: EventEmitter,
  health: Health,
  clock: Pick<RouterDeps, 'now' | 'setTimer'>,
): WarmUp | undefined {
  const eligible = filterEligible(NO_CAPS, config, [...resolved.registry.byId.values()], score);
  const entry = eligible.find((e) => e.builtIn && isAvailable(e, availability, resolved.localEngines));
  if (entry === undefined || eligible.every((e) => e.local)) return undefined;
  if (config.pin !== undefined && config.pin !== entry.id) return undefined;
  let cold = true;
  const listeners: (() => void)[] = [];
  const held: { model?: LanguageModelV4 } = {};
  const load = warmUpLoader(() => {
    held.model = modelFor(entry);
    return held.model;
  });
  const ended = new Promise<void>((release) => {
    const startedAt = clock.now();
    const cancelLimit = timerOf(clock)(() => {
      // The timer can run late, after the device slept. It says that at least the limit has passed.
      events.emit('prep-slow', { target: entry.id, elapsedMs: Math.max(WARM_UP_LIMIT_MS, clock.now() - startedAt) });
      release();
    }, WARM_UP_LIMIT_MS);
    const end = (): void => {
      cold = false;
      cancelLimit();
      release();
      // `refresh` of each control. A subscriber that throws in it is caught
      // by its signal (`createSignal`). A `refresh` that throws for another
      // reason, for example a `quality` function, is caught here and
      // reported. So one control stops no other, and `end` never throws.
      for (const listener of listeners) {
        try {
          listener();
        } catch (err) {
          reportListenerError(err);
        }
      }
    };
    void load(entry.id, new AbortController().signal, () => undefined).then(end, (err: unknown) => {
      const classified = classifyError(err);
      // The rule of a failed preparation. The mark comes before `end`, so
      // the controls read a model in its cooldown and fire no `upgrade`.
      if (!isLocalRefusal(classified.cause)) health.mark(entry.id, classified.kind, clock.now());
      events.emitPrepError({ id: entry.id, error: classified, final: true });
      end();
    });
  });
  return {
    entry,
    cold: (e) => cold && e === entry,
    ended,
    onWarm: (listener) => {
      listeners.push(listener);
    },
    held,
  };
}

/**
 * Settles when `ended` settles, or rejects with the reason of `signal` when
 * the signal aborts first. A call that stops waiting takes its listener off
 * the signal.
 */
function untilEndedOrAborted(ended: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return ended;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort);
    void ended.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

/**
 * `model`, for a router pinned to the built-in model that warms up: each call
 * waits until the warm-up ends, or until its time limit, then goes to the
 * model and opens its own session, which takes milliseconds once the model is
 * warm. A pinned call never goes elsewhere, so it does not open a slow first
 * session beside the one of the warm-up. The signal of the call ends the wait.
 */
function waitForWarmUpOfPin(model: LanguageModelV4, warmUp: WarmUp | undefined, pin: ModelId | undefined) {
  if (warmUp === undefined || pin !== warmUp.entry.id) return model;
  return {
    ...model,
    doGenerate: async (options: LanguageModelV4CallOptions) => {
      await untilEndedOrAborted(warmUp.ended, options.abortSignal);
      return model.doGenerate(options);
    },
    doStream: async (options: LanguageModelV4CallOptions) => {
      await untilEndedOrAborted(warmUp.ended, options.abortSignal);
      return model.doStream(options);
    },
  };
}

/**
 * A child router. Its configuration (`childConfig`) is checked by
 * `resolveConfig` exactly as `createRouter()` checks a fresh configuration,
 * so a child throws what a fresh router with the same configuration
 * throws: `EmptyCandidatePoolError` for `privacy: 'local'` with no local
 * engine, `MissingPinnedModelError` for an unknown pin,
 * `InvalidConfigError` for a value the schema rejects (`InvalidProviderConfigError`
 * inside `providers`).
 *
 * Only the routing fields of the resolved child are used. The registry,
 * the provider clients and the health records are built once per
 * `createRouter()` call and shared by every child through `ctx`.
 */
function withOverrides(
  ctx: RouterCtx,
  parent: Config,
  overrides: Partial<Config>,
): { model: LanguageModelV4; control: Control } {
  // `childConfig` reads the known fields only, so an unknown key is refused
  // here, on the caller's own object. `providers` is a known key: a child keeps
  // the parent's, and saying so is board row ai-router-any.
  refuseUnknownKey(overrides, CONFIG_KEYS);
  // Copied like the root's configuration: the caller's override object (a
  // `quality` record, say) is read now and never again.
  const raw = snapshotConfig(childConfig(parent, overrides));
  return buildModelAndControl(ctx, buildRouterConfig(resolveConfig(raw)), raw);
}

/**
 * The preparation, with the memory gate asked again each time a preparation
 * starts. The targets are chosen when the router is built. A call can load a
 * model after that, and the model stays in the page. So a target that no longer
 * fits the budget that the loaded models leave (`fitsMemoryBudget`, read from
 * the live record) is not loaded: the start emits `'prep-deferred'` with
 * `reason: 'memory'` and does nothing else. Every start passes here: the first
 * call's trigger, `control.warm()` and the rotation after a failure.
 */
function checkMemoryAtStart(
  prepare: Prepare,
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  availability: AvailabilitySnapshot,
  events: EventEmitter,
): Prepare {
  return {
    ...prepare,
    start: (target) => {
      const entry = byId.get(target);
      if (entry !== undefined && !fitsMemoryBudget(entry, availability)) {
        events.emitPrepDeferred({ target, reason: 'memory' });
        return;
      }
      prepare.start(target);
    },
  };
}

function buildPrepare(
  builders: Builders,
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  opts: RouterOptions,
  buildCtx: BuildContext,
  prepCfg: ResolvedPrep,
  events: EventEmitter,
): Prepare {
  const baseLoader: PrepareDeps['loadEngine'] = opts.loadEngine ?? defaultEngineLoader(builders, byId, buildCtx);
  const loader: PrepareDeps['loadEngine'] = opts.crossTab ? withCrossTab(opts.crossTab, baseLoader) : baseLoader;
  return createPrepare({
    ...opts.internals?.clock,
    loadEngine: loader,
    // One default for "a minute with nothing to show": the stall limit of a
    // call and the budget of a preparation. `localStallMs` does not move the
    // budget, and `prep.budgetMs` does not move the limit.
    budgetMs: prepCfg.budgetMs ?? DEFAULT_LOCAL_STALL_MS,
    onSlow: (target, elapsedMs) => events.emit('prep-slow', { target, elapsedMs }),
    ownsRejection: isEngineLoadError,
  });
}

/**
 * How the load step of each local provider package begins the message of its
 * failure. `tests/local-engine-pins.test.ts` holds both against the sources
 * of the packages.
 */
const ENGINE_LOAD_ERROR_PREFIXES: readonly string[] = [
  'Failed to initialize WebLLM engine',
  'Failed to initialize TransformersJS model',
];

/**
 * True for the error that a local provider package throws when a load fails:
 * a `LoadSettingError` of the AI SDK with the message of that package. It is
 * the `ownsRejection` of the preparation: an unhandled rejection in the page
 * ends a preparation only when its reason is this error, and only until the
 * budget passes.
 *
 * The class alone is not enough. The AI SDK throws it for a missing setting
 * of any provider package, a cloud package included. So the message decides
 * too. A package that words its message another way gives "not mine", which
 * is the safe side.
 *
 * `isInstance` and not `instanceof`: each provider package carries its own
 * copy of the class, and the copies share one marker.
 *
 * This is not a sound test, and no sound test exists. The engines leave
 * promises with no handler in a few places, and those reject with plain
 * platform errors (a `DOMException` of the Cache API, a `TypeError`) that an
 * analytics request also produces. So those are "not mine". And this error
 * can come from another load in the page: a second router, or a direct use of
 * a provider package. The preparation then ends while its own load still
 * runs. It starts no load beside it (`createPrepare` runs one loader at a
 * time), but the end of that load goes unnoticed.
 */
function isEngineLoadError(reason: unknown): boolean {
  if (!LoadSettingError.isInstance(reason)) return false;
  return ENGINE_LOAD_ERROR_PREFIXES.some((prefix) => reason.message.startsWith(prefix));
}

function defaultEngineLoader(
  builders: Builders,
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  buildCtx: BuildContext,
): PrepareDeps['loadEngine'] {
  return warmUpLoader((target) => {
    const entry = byId.get(target);
    if (!entry) throw new Error(`local-first-ai: prep target ${target} missing from registry`);
    const builder = builders.get(entry.provider);
    if (!builder) throw new Error(`local-first-ai: no client for prep target's provider '${entry.provider}'`);
    return builder.languageModel(suffix(target), buildCtx);
  });
}

/**
 * Builders keyed by adapter id. Built once per createRouter() call.
 * Each adapter encapsulates its provider client + per-call settings
 * shape behind one method: `languageModel(suffix, ctx)`. The router
 * never sees the underlying client or any engine-specific settings.
 */
type Builders = ReadonlyMap<string, LanguageModelBuilder>;

function createBuilders(resolved: ResolvedConfig): Builders {
  const out = new Map<string, LanguageModelBuilder>();
  for (const adapter of CLOUD_ADAPTERS) {
    const cfg = resolved.providers[adapter.id];
    if (cfg !== undefined) out.set(adapter.id, adapter.createProvider(cfg));
  }
  for (const engine of resolved.localEngines.values()) {
    out.set(engine.id, engine.createProvider());
  }
  return out;
}

function suffix(id: ModelId): string {
  const slash = id.indexOf('/');
  return slash === -1 ? id : id.slice(slash + 1);
}

function resolveModel(builders: Builders, entry: RegistryEntry, ctx: BuildContext): LanguageModelV4 {
  const builder = builders.get(entry.provider);
  if (builder) return builder.languageModel(suffix(entry.id), ctx);
  throw new Error(`local-first-ai: no provider client wired for entry ${entry.id} (provider ${entry.provider})`);
}

function buildRouterConfig(resolved: ResolvedConfig): RouterConfig {
  const base: RouterConfig = {
    privacy: resolved.privacy,
    costCeiling: resolved.costCeiling,
    localPreference: resolved.localPreference,
    costPreference: resolved.costPreference,
    ...(resolved.quality !== undefined && { quality: resolved.quality }),
    ...(resolved.minLocalQuality !== undefined && { minLocalQuality: resolved.minLocalQuality }),
    ...(resolved.localStallMs !== undefined && { localStallMs: resolved.localStallMs }),
    ...(resolved.minLocalTokensPerSecond !== undefined && {
      minLocalTokensPerSecond: resolved.minLocalTokensPerSecond,
    }),
  };
  if (resolved.pin === undefined) return base;
  const minted = modelId(resolved.pin);
  return minted.isOk() ? { ...base, pin: minted.value } : base;
}

/** Field-by-field equality of two `current` values. It names every field of `ControlCurrent`. */
function sameCurrent(a: ControlCurrent, b: ControlCurrent): boolean {
  const same: { readonly [K in keyof ControlCurrent]-?: boolean } = {
    id: a.id === b.id,
    provider: a.provider === b.provider,
    local: a.local === b.local,
    degraded: a.degraded === b.degraded,
    belowFloor: a.belowFloor === b.belowFloor,
  };
  return Object.values(same).every((equal) => equal);
}

interface BuildControlDeps {
  readonly ctx: RouterCtx;
  readonly config: RouterConfig;
  /**
   * The configuration as a caller would write it; the parent of any `with()`
   * child. Always a copy the router owns (`snapshotConfig`), never the
   * caller's object.
   */
  readonly raw: Config;
}

function buildControl(deps: BuildControlDeps): Control {
  const { ctx, config, raw } = deps;
  const { resolved, health, slow, availability, events, prepare } = ctx;
  const isSlow = (e: RegistryEntry): boolean => slow.speedOf(e.id) !== undefined;
  const allEntries = [...resolved.registry.byId.values()];

  // "Serves now": healthy, usable without a download, and not cold where
  // cold counts (`coldCounts`). One rule for `candidates[].available`, for
  // the first step of the pick in `recompute`, and for `current.degraded`.
  const servesAt = (e: RegistryEntry, now: number): boolean =>
    health.isHealthy(e.id, now) &&
    isAvailable(e, availability, resolved.localEngines) &&
    !(coldCounts && ctx.warmUp?.cold(e) === true);

  // Whether a local entry is off (`LocalAdapter.isOff`): it cannot serve, and
  // no call ends that. A cloud entry has no engine to turn off.
  const isOff = (e: RegistryEntry): boolean =>
    isLocalEngineId(e.provider) && resolved.localEngines.get(e.provider)?.isOff(e, availability) === true;

  // The default view of the scores: the override resolved against NO_CAPS
  // (no specific call). `candidates[].score` and the `minLocalQuality` floor
  // both read it here. Per-call ranking may differ when the consumer's
  // quality function reads ctx.required — that's expected and documented.
  const rankContext: RankContext = { required: NO_CAPS, availability };
  const score: ScoreFn = (e) => resolveScore(e, rankContext, config.quality);

  // `current.belowFloor` for one entry. With a cloud model eligible, policy
  // drops every such entry, so only a pin or a local-only router gets here
  // with `true`.
  const belowFloor = (e: RegistryEntry): boolean => isBelowLocalFloor(e, config, score);

  // What `current` says about one entry at one moment. Degraded says whether
  // the entry itself serves now. A pinned model is judged on its own state,
  // not on its rank: a healthy pinned model that is not the top-ranked one,
  // or that policy keeps out of the ranking, is the model that serves and is
  // not degraded. A pin stays subject to health, so a pinned model in a
  // cooldown is degraded.
  const describe = (e: RegistryEntry, now: number): ControlCurrent => ({
    id: e.id,
    provider: e.provider,
    local: e.local,
    degraded: !servesAt(e, now),
    belowFloor: belowFloor(e),
  });

  // The entries this control's router can serve by policy, the floor
  // included. One call for `recompute` and for `outranksCurrent`.
  const eligibleNow = (): readonly RegistryEntry[] => filterEligible(NO_CAPS, config, allEntries, score);

  // Whether a cold model reads as not serving for this control. The router
  // puts a cold model after a cloud model that serves now (`RouterDeps.cold`).
  // A control pinned to the model, or one with no cloud model in its policy,
  // has nothing to put before it: its call waits for the model and gets an
  // answer from it, so the model serves.
  const coldCounts = config.pin === undefined && eligibleNow().some((e) => !e.local);

  // `entry` is the entry that `current` describes, one of `allEntries`, so a
  // caller needs no lookup by id.
  const recompute = (): {
    candidates: readonly ControlCandidate[];
    current: ControlCurrent;
    entry: RegistryEntry;
  } => {
    const eligible = eligibleNow();
    const ranked = slowLast(
      rankByTier(eligible, availability, NO_CAPS, config.quality, config.localPreference, config.costPreference),
      isSlow,
    );
    const now = ctx.clock.now();
    const servesNow = (e: RegistryEntry): boolean => servesAt(e, now);
    const cs: readonly ControlCandidate[] = ranked.map((e) => ({
      id: e.id,
      score: score(e),
      available: servesNow(e),
    }));
    // Pin overrides selection — the router proceeds against a pinned
    // candidate even when policy/health would skip it. Mirror that here so
    // control.current honours the consumer's explicit choice.
    const pinned = config.pin !== undefined ? resolved.registry.byId.get(config.pin) : undefined;
    // Four-step pick: (1) immediately servable, (2) healthy and loadable
    // but needs a download, (3) loadable but in a health cooldown,
    // (4) last-resort highest-rank when the device can load nothing.
    // Steps (2) and (3) prevent silently picking a webllm entry that
    // won't fit the GPU buffer or a transformers-js entry that would OOM
    // the browser. Step (3) exists because a cooldown ends and a device
    // limit does not: when every loadable entry has just failed, `current`
    // still names one of them, never an entry the device cannot load.
    const available = ranked.find(servesNow);
    const loadable =
      available ??
      ranked.find((e) => health.isHealthy(e.id, now) && canLoad(e, availability, resolved.localEngines)) ??
      ranked.find((e) => canLoad(e, availability, resolved.localEngines));
    const choice = pinned ?? loadable ?? ranked[0];
    if (!choice) {
      throw new Error(
        'local-first-ai: no eligible entries for the configured registry (resolveConfig should have caught this)',
      );
    }
    return { candidates: cs, current: describe(choice, now), entry: choice };
  };

  const initial = recompute();
  const status = createSignal<'ready' | 'preparing'>('ready');
  // `recompute` and `describe` build a new object each time. Compared field
  // by field, a `set` with nothing new in it reaches no subscriber.
  const current = createSignal<ControlCurrent>(initial.current, { equals: sameCurrent });
  const progress = createSignal<number | null>(null);
  const candidates = createSignal<readonly ControlCandidate[]>(initial.candidates);
  const slowNow = (): readonly ControlSlowModel[] =>
    [...slow.all()].map(([id, tokensPerSecond]) => ({ id, tokensPerSecond }));
  const slowModels = createSignal<readonly ControlSlowModel[]>(slowNow());

  // outranksCurrent: compare a candidate entry against the current pick
  // via the same tier function as ranking. Two-entry compare keeps the
  // comparison local — independent of which third-party entries happen
  // to be `available`/`loadable` right now.
  //
  // A pinned control has one model, the pin: nothing outranks it. The router
  // serves the pin whatever else becomes ready, so `current` stays on it and
  // no `upgrade` is announced. Each `with()` child has its own `config`, so a
  // pinned child stays while its unpinned parent moves.
  //
  // A target that this control's policy drops outranks nothing: the router
  // never serves it. The preparation target follows the root configuration,
  // so a child with a cloud model and a floor above the target sees a model
  // become ready that it cannot use.
  //
  // `moveToward` says which kind of move it is (`moveOf`): a move that only a
  // slow mark explains takes `current` along and is no upgrade.
  const moveToward = (target: RegistryEntry): 'upgrade' | 'move' | 'stay' => {
    if (config.pin !== undefined) return 'stay';
    if (!eligibleNow().includes(target)) return 'stay';
    const fromId = current.get().id;
    const fromEntry = allEntries.find((e) => e.id === fromId);
    if (fromEntry === undefined) return 'upgrade';
    const ranked = rankByTier(
      [fromEntry, target],
      availability,
      NO_CAPS,
      config.quality,
      config.localPreference,
      config.costPreference,
    );
    return moveOf(ranked, target, isSlow);
  };
  const outranksCurrent = (target: RegistryEntry): boolean => moveToward(target) !== 'stay';

  // Refresh on any state change that could shift ranking — recompute
  // candidates, then check whether recompute's preferred pick strictly
  // outranks the current pick. Only swap on a true improvement; never
  // downgrade `current` because of a transient state (e.g. anthropic
  // marked unhealthy on a failed call shouldn't drop current to a
  // tier-4 uncached webllm fallback). The compare-and-swap mirrors the
  // prep-ready guard so cache changes from other paths (cross-tab
  // sync, health-restored cached entries) also get a promotion path.
  //
  // When `current` keeps its model, the other fields are still brought up
  // to date for that model: `degraded` turns true when it goes into a health
  // cooldown and false again once the cooldown is over. Nothing runs when a
  // cooldown ends, so the way back shows on the next refresh after it.
  const refresh = (): void => {
    const next = recompute();
    candidates.set(next.candidates);
    const prev = current.get();
    if (next.current.id === prev.id) {
      current.set(next.current);
      return;
    }
    const move = moveToward(next.entry);
    if (move !== 'stay') {
      current.set(next.current);
      // `upgrade` says that a better model is ready. A move that only a slow
      // mark on the current model explains is not that: `call-slow` reported it.
      if (move === 'upgrade') events.emitUpgrade({ from: prev.id, to: next.current.id });
      return;
    }
    // `recompute` named another model that is no improvement. `current`
    // keeps its model, and says what is true of that model now, unless that
    // model is off (`LocalAdapter.isOff`): it cannot serve, and no call ends
    // that, as under a Worker hold of another model whose load succeeded.
    // Then `current` moves to what `recompute` named, and that move is no
    // upgrade. A cooldown and a stall can end, and so can a Worker hold while
    // the load of its holder runs (a hold on transformers.js counts only once
    // that load has ended). Then `current` keeps its model, marked
    // `degraded`, and its return is no upgrade either. A stall whose call
    // never ends keeps it so until the page reloads.
    const keptEntry = allEntries.find((e) => e.id === prev.id);
    if (keptEntry === undefined) return;
    if (isOff(keptEntry)) {
      current.set(next.current);
      return;
    }
    current.set(describe(keptEntry, ctx.clock.now()));
  };
  health.onChange(refresh);
  // An attempt can change what an engine answers: a refusal takes its model
  // away (`isLocalRefusal`), and a built-in model that is back serves again.
  // Neither marks health, so the ranking is read again after each attempt.
  events.on('attempt', () => refresh());
  // The end of a warm-up makes the built-in model serve.
  ctx.warmUp?.onWarm(refresh);
  // A new slow mark moves the model behind the others, so the ranking is read again.
  slow.onChange(() => {
    slowModels.set(slowNow());
    refresh();
  });

  if (prepare) {
    wirePrepareIntoControl(
      prepare,
      resolved.registry.byId,
      outranksCurrent,
      belowFloor,
      status,
      current,
      progress,
      events,
      refresh,
    );
  }

  // EventEmitter's `on(event, handler)` is already typed via a generic
  // keyof EventMap → conditional payload, so we delegate directly.
  const on = <E extends keyof ControlEventMap>(event: E, handler: (e: ControlEventMap[E]) => void): (() => void) =>
    events.on(event, handler);

  const warm = (): void => {
    if (ctx.prepare && ctx.prepTarget) ctx.prepare.start(ctx.prepTarget.id);
  };

  return {
    status,
    current,
    progress,
    candidates,
    slow: slowModels,
    on,
    warm,
    with: (overrides) => withOverrides(ctx, raw, overrides),
  };
}

function wirePrepareIntoControl(
  prepare: Prepare,
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  outranksCurrent: (target: RegistryEntry) => boolean,
  belowFloor: (target: RegistryEntry) => boolean,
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
      if (target !== undefined && outranksCurrent(target)) {
        // Prep target genuinely beats the current pick by tier+quality —
        // promote and emit upgrade. The outranks guard prevents
        // swapping current to a freshly-cached but lower-ranked entry
        // (e.g. cached webllm with quality below an active prompt-api).
        const from = current.get();
        const to: ControlCurrent = {
          id: target.id,
          provider: target.provider,
          local: target.local,
          degraded: false,
          belowFloor: belowFloor(target),
        };
        current.set(to);
        events.emitUpgrade({ from: from.id, to: to.id });
      }
      // else: prep cached the target but it didn't outrank current.
      // Treat as a pure cache warm-up — current stays, no upgrade.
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
