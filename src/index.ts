import { type AnthropicProvider, createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI, type OpenAIProvider } from '@ai-sdk/openai';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { createWebLLM, type WebLLMProvider } from '@browser-ai/web-llm';
import { type ResolvedConfig, resolveConfig } from './config';
import { createHealth, createSessionHealthStorage, type Health } from './health';
import type { RequiredCapabilities } from './pipeline/capability';
import { filterEligible } from './pipeline/policy';
import { rank } from './pipeline/ranking';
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
  on(event: 'upgrade' | 'attempt', handler: (e: unknown) => void): () => void;
}

export function smartRouter(input: Config): { model: LanguageModelV3; control: Control } {
  const resolved = resolveConfig(input);
  const health = createHealth({ storage: createSessionHealthStorage(SESSION_HEALTH_KEY) });
  const clients = createProviderClients(resolved);
  const model = createRouter({
    registry: resolved.registry,
    health,
    config: buildRouterConfig(resolved),
    resolveModel: (entry) => resolveModel(clients, entry),
    now: () => Date.now(),
  });
  const control = buildControl(resolved, health);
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

function buildControl(resolved: ResolvedConfig, health: Health): Control {
  const allEntries = [...resolved.registry.byId.values()];
  const eligible = filterEligible(NO_CAPS, { privacy: resolved.privacy, ambition: resolved.ambition }, allEntries);
  const ranked = rank(eligible);
  const now = Date.now();

  const initialCandidates: readonly ControlCandidate[] = ranked.map((e) => ({
    id: e.id,
    score: e.quality,
    available: health.isHealthy(e.id, now),
  }));

  const firstAvailable = ranked.find((e) => health.isHealthy(e.id, now)) ?? ranked[0];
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

  return {
    status: createSignal<'ready' | 'preparing'>('ready'),
    current: createSignal<ControlCurrent>(initialCurrent),
    progress: createSignal<number | null>(null),
    candidates: createSignal<readonly ControlCandidate[]>(initialCandidates),
    with: () => {
      throw new Error('smart-llm: control.with() lands in Slice 5');
    },
    on: () => () => {
      /* Slice 1 stub */
    },
  };
}
