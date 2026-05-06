import { type AnthropicProvider, createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI, type OpenAIProvider } from '@ai-sdk/openai';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { createWebLLM, type WebLLMProvider } from '@browser-ai/web-llm';
import { type AvailabilitySnapshot, isAvailable, NO_AVAILABILITY } from './availability';
import { type ResolvedConfig, resolveConfig } from './config';
import { type AttemptEvent, createEvents, type EventEmitter, type UpgradeEvent } from './events';
import { createHealth, createSessionHealthStorage, type Health } from './health';
import type { RequiredCapabilities } from './pipeline/capability';
import { filterEligible } from './pipeline/policy';
import { rankByTier } from './pipeline/ranking';
import type { Prepare, PrepareStatus } from './prepare';
import type { RegistryEntry } from './registry';
import { createRouter, type RouterConfig } from './router';
import type { Config } from './schemas';
import { createSignal, type Signal } from './signal';
import { type ModelId, modelId } from './types/branded';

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

export interface Control {
  readonly status: Signal<'ready' | 'preparing'>;
  readonly current: Signal<ControlCurrent>;
  readonly progress: Signal<number | null>;
  readonly candidates: Signal<readonly ControlCandidate[]>;
  with(overrides: Partial<Config>): { model: LanguageModelV3; control: Control };
  /** Subscribe to an upgrade. Slice 3.4 fires this on prep completion. */
  onUpgrade(handler: (e: UpgradeEvent) => void): () => void;
  /** Subscribe to per-call attempt outcomes. Slice 3.5 fires this from the router. */
  onAttempt(handler: (e: AttemptEvent) => void): () => void;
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
   *
   * Production wiring: at smartRouter() call time, await
   * probeDevice() + walking the registry's webllm entries through
   * createCacheProbe().isCached(modelSuffix), then pass the resulting
   * snapshot in. The library doesn't probe automatically because
   * smartRouter() must stay synchronous to fit DESIGN.md's contract.
   */
  readonly availability?: AvailabilitySnapshot;
}

export function smartRouter(
  input: Config,
  opts: SmartRouterOptions = {},
): { model: LanguageModelV3; control: Control } {
  const resolved = resolveConfig(input);
  const availability = opts.availability ?? NO_AVAILABILITY;
  const health = createHealth({ storage: createSessionHealthStorage(SESSION_HEALTH_KEY) });
  const clients = createProviderClients(resolved);
  const model = createRouter({
    registry: resolved.registry,
    health,
    availability,
    config: buildRouterConfig(resolved),
    resolveModel: (entry) => resolveModel(clients, entry),
    now: () => Date.now(),
  });
  const events = createEvents();
  const control = buildControl({ resolved, health, availability, events });
  return { model, control };
}

interface ProviderClients {
  anthropic?: AnthropicProvider;
  openai?: OpenAIProvider;
  webllm?: WebLLMProvider;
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
  throw new Error(`smart-llm: no provider client wired for entry ${entry.id} (provider ${entry.provider})`);
}

function buildRouterConfig(resolved: ResolvedConfig): RouterConfig {
  const base: RouterConfig = { privacy: resolved.privacy, ambition: resolved.ambition };
  if (resolved.pin === undefined) return base;
  const minted = modelId(resolved.pin);
  return minted.isOk() ? { ...base, pin: minted.value } : base;
}

interface BuildControlDeps {
  readonly resolved: ResolvedConfig;
  readonly health: Health;
  readonly availability: AvailabilitySnapshot;
  readonly events: EventEmitter;
  readonly prepare?: Prepare;
}

function buildControl(deps: BuildControlDeps): Control {
  const { resolved, health, availability, events, prepare } = deps;
  const allEntries = [...resolved.registry.byId.values()];
  const eligible = filterEligible(NO_CAPS, { privacy: resolved.privacy, ambition: resolved.ambition }, allEntries);
  const ranked = rankByTier(eligible, availability);
  const now = Date.now();

  const initialCandidates: readonly ControlCandidate[] = ranked.map((e) => ({
    id: e.id,
    score: e.quality,
    available: health.isHealthy(e.id, now) && isAvailable(e, availability),
  }));

  const firstAvailable = ranked.find((e) => health.isHealthy(e.id, now) && isAvailable(e, availability)) ?? ranked[0];
  if (!firstAvailable) {
    throw new Error(
      'smart-llm: no eligible entries for the configured registry (resolveConfig should have caught this)',
    );
  }
  const initialCurrent: ControlCurrent = {
    id: firstAvailable.id,
    provider: firstAvailable.provider,
    local: firstAvailable.local,
  };

  const status = createSignal<'ready' | 'preparing'>('ready');
  const current = createSignal<ControlCurrent>(initialCurrent);
  const progress = createSignal<number | null>(null);
  const candidates = createSignal<readonly ControlCandidate[]>(initialCandidates);

  if (prepare) wirePrepareIntoControl(prepare, resolved.registry.byId, status, current, progress, events);

  return {
    status,
    current,
    progress,
    candidates,
    onUpgrade: events.onUpgrade,
    onAttempt: events.onAttempt,
    with: () => {
      throw new Error('smart-llm: control.with() lands in Slice 5');
    },
  };
}

function wirePrepareIntoControl(
  prepare: Prepare,
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  status: ReturnType<typeof createSignal<'ready' | 'preparing'>>,
  current: ReturnType<typeof createSignal<ControlCurrent>>,
  progress: ReturnType<typeof createSignal<number | null>>,
  events: EventEmitter,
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
      return;
    }
    if (s.state === 'downgraded') {
      status.set('ready');
      progress.set(null);
    }
  });
}
