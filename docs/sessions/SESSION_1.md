# Session 1 — smart-llm Day 0 + start of Slice 1

## Context this session is starting from

`smart-llm` is a routing library to be built. It produces a Vercel AI SDK `LanguageModelV2` that picks the best available model from configured cloud providers + local browser inference.

- Design is locked in `/Users/wporoslo/my-dev/llm-pick/DESIGN_PROPOSAL10.md`. Read it first if context isn't loaded.
- Implementation plan is in `/Users/wporoslo/my-dev/llm-pick/IMPLEMENTATION_PLAN.md`. Day-by-day strategy.
- Predecessor library `llm-pick` lives in this repo. It will not ship; it served as the proving ground. Specific files are flagged as "carry" items.

This session covers: Day 0 setup (~3-4 hours) + the start of Slice 1 (rest of the day). Goal: end the day with a passing failover test against two mocked AI SDK providers.

---

## Pre-flight (10 minutes)

Verify the working directory and design context:

1. Confirm we have `DESIGN_PROPOSAL10.md` and `IMPLEMENTATION_PLAN.md` accessible. If not, load them.
2. Confirm we have `llm-pick/` source available for carries (`src/signal.ts`, `src/device.ts`, `src/scoring.ts`, `tests/scoring.test.ts`, `tests/dispatch.test.ts`, `scripts/refresh-benchmarks.ts`, etc).
3. Working directory for this session: TBD by user. Recommendation: `/Users/wporoslo/my-dev/smart-llm/` (sibling to llm-pick).

---

## Hour 1 — Repo + tooling setup

Create the new repo with the same toolchain as llm-pick. Most of this is mechanical.

### 1.1 — Initialize repo (15 min)

```bash
mkdir /Users/wporoslo/my-dev/smart-llm
cd /Users/wporoslo/my-dev/smart-llm
git init
bun init -y
```

Edit the generated `package.json` to:

```json
{
  "name": "smart-llm",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "sideEffects": false,
  "exports": {
    ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
    "./registry": { "types": "./dist/registry/index.d.ts", "import": "./dist/registry/index.js" },
    "./svelte": { "types": "./dist/svelte/index.d.ts", "import": "./dist/svelte/index.js" }
  },
  "files": ["dist", "CHANGELOG.md", "README.md", "LICENSE"],
  "engines": { "node": ">=18" },
  "peerDependencies": {
    "ai": "^6.0.0",
    "@ai-sdk/anthropic": "^2.0.0",
    "@ai-sdk/openai": "^2.0.0",
    "@browser-ai/web-llm": "*"
  },
  "peerDependenciesMeta": {
    "@ai-sdk/anthropic":   { "optional": true },
    "@ai-sdk/openai":      { "optional": true },
    "@browser-ai/web-llm": { "optional": true }
  },
  "scripts": {
    "build":      "tsup",
    "dev":        "tsup --watch",
    "test":       "bun test",
    "typecheck":  "tsgo --noEmit",
    "lint":       "biome check .",
    "lint:fix":   "biome check --write .",
    "ci":         "bun run lint && bun run typecheck && bun test && bun run build"
  }
}
```

Note: the exact `ai` and `@ai-sdk/*` major versions need confirming when this is run — the spec is moving. Check `npm view ai version` and `npm view @ai-sdk/anthropic version` first. The peer ranges should be the latest stable major.

### 1.2 — Install dev tooling (10 min)

```bash
bun add -d typescript @typescript/native-preview tsup @biomejs/biome @types/bun fast-check
bun add -d hyparquet  # for the benchmark refresh script later
```

Note: `@typescript/native-preview` provides `tsgo`. If the user's environment has issues with the native preview, fall back to `typescript` and use `tsc --noEmit` in the `typecheck` script.

### 1.3 — TypeScript config (10 min)

Carry from llm-pick's `tsconfig.json`. Strict settings are load-bearing.

```jsonc
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable", "WebWorker"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noEmit": true,
    "declaration": true,
    "types": ["bun-types"],
    "skipLibCheck": true,
    "isolatedModules": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "rootDir": "./src"
  },
  "include": ["src/**/*", "tests/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

### 1.4 — tsup config (5 min)

```ts
// tsup.config.ts
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index:          'src/index.ts',
    'registry/index': 'src/registry/index.ts',
    'svelte/index':   'src/svelte/index.ts',
  },
  external: ['ai', '@ai-sdk/anthropic', '@ai-sdk/openai', '@browser-ai/web-llm'],
  format: ['esm'],
  dts: true,
  clean: true,
  splitting: true,
  treeshake: true,
  outDir: 'dist',
});
```

### 1.5 — biome config (5 min)

Copy `biome.json` from llm-pick verbatim. The lint rules and formatter settings transfer cleanly.

### 1.6 — Stub source tree (10 min)

```bash
mkdir -p src/{pipeline,registry,probes,local,svelte,errors}
mkdir -p tests scripts
touch src/index.ts src/registry/index.ts src/svelte/index.ts
```

Initial `src/index.ts`:

```ts
export function smartRouter(_config: unknown): never {
  throw new Error('not implemented');
}
```

Initial `src/registry/index.ts`:

```ts
export {};
```

Initial `src/svelte/index.ts`:

```ts
export {};
```

Run `bun run typecheck` — should pass with no errors. If it does, the toolchain is wired correctly.

---

## Hour 2 — Carry foundational code from llm-pick

### 2.1 — Signal primitive (30 min)

Read llm-pick's `src/signal.ts` first. The current implementation fires synchronously with the current value on subscribe (Svelte-shaped). For smart-llm, this needs to fire only on change (React's `useSyncExternalStore`-shaped per design v10).

Write `src/signal.ts`:

```ts
/**
 * Reactive value primitive. Shaped to React's useSyncExternalStore contract:
 * - get() returns the current value (used as getSnapshot).
 * - subscribe(fn) registers fn to fire ONLY on subsequent changes (NOT
 *   synchronously on subscribe). Returns an unsubscribe function.
 *
 * The synchronous-fire-on-subscribe behavior that Svelte's store contract
 * expects is provided by the @smart-llm/svelte adapter, not by this primitive.
 */
export interface Signal<T> {
  get(): T;
  subscribe(listener: (value: T) => void): () => void;
}

export interface WritableSignal<T> extends Signal<T> {
  set(value: T): void;
}

export interface SignalOptions<T> {
  equals?: (a: T, b: T) => boolean;
}

export function createSignal<T>(initial: T, opts?: SignalOptions<T>): WritableSignal<T> {
  let value = initial;
  const equals = opts?.equals ?? Object.is;
  const subs = new Set<(v: T) => void>();

  return {
    get: () => value,
    set(next: T) {
      if (equals(value, next)) return;
      value = next;
      for (const fn of subs) fn(value);
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}
```

Write `tests/signal.test.ts`:

```ts
import { describe, expect, it, mock } from 'bun:test';
import { createSignal } from '../src/signal';

describe('Signal', () => {
  it('subscribe does NOT fire synchronously on subscription', () => {
    const s = createSignal(0);
    const fn = mock();
    s.subscribe(fn);
    expect(fn).not.toHaveBeenCalled();
  });

  it('subscribe fires on subsequent set()', () => {
    const s = createSignal(0);
    const fn = mock();
    s.subscribe(fn);
    s.set(1);
    expect(fn).toHaveBeenCalledWith(1);
  });

  it('subscribe does not fire when set() value equals current', () => {
    const s = createSignal(5);
    const fn = mock();
    s.subscribe(fn);
    s.set(5);
    expect(fn).not.toHaveBeenCalled();
  });

  it('unsubscribe stops further notifications', () => {
    const s = createSignal(0);
    const fn = mock();
    const unsub = s.subscribe(fn);
    s.set(1);
    unsub();
    s.set(2);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('get() returns current value', () => {
    const s = createSignal('hello');
    expect(s.get()).toBe('hello');
    s.set('world');
    expect(s.get()).toBe('world');
  });

  it('respects custom equals option', () => {
    const s = createSignal({ id: 1 }, { equals: (a, b) => a.id === b.id });
    const fn = mock();
    s.subscribe(fn);
    s.set({ id: 1 });
    expect(fn).not.toHaveBeenCalled();
    s.set({ id: 2 });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
```

Run `bun test`. All six tests should pass.

### 2.2 — Svelte adapter (10 min)

Write `src/svelte/index.ts`:

```ts
import type { Signal } from '../signal';

export function svelteStore<T>(signal: Signal<T>): { subscribe(run: (v: T) => void): () => void } {
  return {
    subscribe(run: (v: T) => void) {
      run(signal.get());           // immediate fire (Svelte contract)
      return signal.subscribe(run); // subsequent changes
    },
  };
}
```

Add a quick test:

```ts
// tests/svelte.test.ts
import { describe, expect, it, mock } from 'bun:test';
import { createSignal } from '../src/signal';
import { svelteStore } from '../src/svelte';

describe('svelteStore', () => {
  it('fires synchronously on subscribe with current value', () => {
    const s = createSignal(42);
    const store = svelteStore(s);
    const fn = mock();
    store.subscribe(fn);
    expect(fn).toHaveBeenCalledWith(42);
  });
});
```

### 2.3 — Errors (20 min)

Write `src/errors.ts`:

```ts
export type ErrorClass =
  | 'auth'
  | 'network'
  | 'rate-limit'
  | 'capability'
  | 'resource'
  | 'permission'
  | 'timeout'
  | 'other';

export interface AttemptRecord {
  candidate: string;
  error: unknown;
  classification: ErrorClass;
  durationMs: number;
}

export class RouterError extends Error {
  constructor(
    public attempts: AttemptRecord[],
    public reason: 'all-exhausted' | 'no-eligible-candidates',
  ) {
    super(`smart-llm: ${reason} (${attempts.length} attempts)`);
    this.name = 'RouterError';
  }
}

export class NoProvidersError extends Error {
  constructor() {
    super('smart-llm: no providers configured or no candidates derivable');
    this.name = 'NoProvidersError';
  }
}

export class InvalidProviderConfigError extends Error {
  constructor(provider: string, message: string) {
    super(`smart-llm: invalid config for provider '${provider}': ${message}`);
    this.name = 'InvalidProviderConfigError';
  }
}

export class MissingPinnedModelError extends Error {
  constructor(public id: string) {
    super(`smart-llm: pinned model '${id}' not served by any configured provider`);
    this.name = 'MissingPinnedModelError';
  }
}

export class EmptyCandidatePoolError extends Error {
  constructor(public reason: string) {
    super(`smart-llm: candidate pool is empty after filtering — ${reason}`);
    this.name = 'EmptyCandidatePoolError';
  }
}

/**
 * Maps a thrown provider error to an ErrorClass. Conservative: anything
 * unrecognized falls through to 'other' rather than guessing.
 */
export function classifyError(err: unknown): ErrorClass {
  if (err instanceof DOMException && err.name === 'AbortError') return 'other';
  if (!(err instanceof Error)) return 'other';

  const msg = err.message.toLowerCase();
  // Status code parsing — providers throw with status info either via .status,
  // .response.status, or in the message. Check all three.
  const status = (err as { status?: number; response?: { status?: number } }).status
    ?? (err as { response?: { status?: number } }).response?.status;

  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate-limit';
  if (status !== undefined && status >= 500) return 'network';
  if (msg.includes('timeout') || msg.includes('timed out')) return 'timeout';
  if (msg.includes('rate limit') || msg.includes('quota')) return 'rate-limit';
  if (msg.includes('unauthorized') || msg.includes('forbidden')) return 'auth';
  return 'other';
}
```

Add a quick test for `classifyError` covering each branch.

---

## Hour 3 — Quality-score sourcing decision + registry skeleton

### 3.1 — Quality-score sourcing (30 min)

Read `IMPLEMENTATION_PLAN.md` section D0.5. The recommendation is **Option C** (hybrid: weighted composite when both Arena ELO and Open LLM Composite present, single-source otherwise, hand-curate the rest).

Verify this is still right by examining what's available in llm-pick's existing benchmarks data:

```bash
cat /Users/wporoslo/my-dev/llm-pick/src/adapters/webllm/benchmarks.json | head
```

Coverage check: how many entries have ELO-only, Open LLM-only, both, neither?

```bash
cat /Users/wporoslo/my-dev/llm-pick/src/adapters/webllm/benchmarks.json | python3 -c "
import sys, json
d = json.load(sys.stdin)['entries']
elo_only = sum(1 for v in d.values() if v.get('arenaElo') and not v.get('openLlmComposite'))
ollm_only = sum(1 for v in d.values() if v.get('openLlmComposite') and not v.get('arenaElo'))
both = sum(1 for v in d.values() if v.get('arenaElo') and v.get('openLlmComposite'))
neither = sum(1 for v in d.values() if not v.get('arenaElo') and not v.get('openLlmComposite'))
print(f'elo only: {elo_only}, ollm only: {ollm_only}, both: {both}, neither: {neither}')
"
```

Based on output, confirm Option C makes sense. Document the decision in `docs/DESIGN_DECISIONS.md`:

```markdown
# Design Decisions

## Quality-score sourcing (Day 0, Slice 1)

**Decision:** Hybrid composite. When Arena ELO is present, normalize to [0, 1]
via `(elo - 900) / 600` clamped. When Open LLM Composite is present, use it
directly. When both are present, compose with weights `0.6 × eloNorm + 0.4 × ollmComposite`.
When neither is present, use a hand-curated value tied to family + size + recency.

**Why:** Single-source approaches leave coverage gaps (Arena ELO sparse for
OSS, Open LLM Composite absent for cloud frontier). Hybrid handles both ends.

**Stability:** The composite weights and the ELO normalization constants are
NOT part of the public API. Per v10 (DESIGN_PROPOSAL10.md), only the
monotonicity envelope is contracted. The numbers can be retuned in minor
versions if real deployment data shows them mistuned.
```

### 3.2 — Registry skeleton (30 min)

Write `src/registry/index.ts`:

```ts
export interface RegistryEntry {
  /** Canonical id, format `provider/model-id`. */
  id: string;
  /** Provider name (matches Config.providers key). */
  provider: 'anthropic' | 'openai' | 'google' | 'openrouter' | 'webllm';
  /** True for in-process/local engines (webllm). */
  local: boolean;
  /** Quality score in [0, 1]; sourced per docs/DESIGN_DECISIONS.md. */
  quality: number;
  /** Capability bits. */
  capabilities: {
    tools: boolean;
    vision: boolean;
    audio: boolean;
    json: boolean;
    contextWindow: number;
  };
  /** Pricing tier; affects ambition: 'default' filtering. */
  costTier: 'free' | 'low' | 'medium' | 'high';
  /** Frontier-class models excluded by ambition: 'default'. */
  frontier: boolean;
  /** Approximate first-token latency ms; informs progressive enhancement. */
  typicalFirstTokenMs: number;
  /** Model size in MB (relevant for local; null for cloud). */
  sizeMB: number | null;
}

export interface Registry {
  byId: Map<string, RegistryEntry>;
  byProvider: Map<string, RegistryEntry[]>;
}
```

Hardcode 4 entries each for anthropic and openai in `src/registry/anthropic.ts` and `src/registry/openai.ts`. Use real model ids and real-but-approximate quality scores. These will be refined by the refresh script later.

```ts
// src/registry/anthropic.ts
import type { RegistryEntry } from './index';

export const anthropic: RegistryEntry[] = [
  {
    id: 'anthropic/claude-haiku-4-5',
    provider: 'anthropic',
    local: false,
    quality: 0.78,  // approx; will refresh
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'low',
    frontier: false,
    typicalFirstTokenMs: 600,
    sizeMB: null,
  },
  // ... 3 more entries (sonnet, opus tier-mapped)
];
```

```ts
// src/registry/openai.ts (similar shape)
```

Wire them in `src/registry/index.ts`:

```ts
import { anthropic } from './anthropic';
import { openai } from './openai';

export function buildRegistry(enabledProviders: string[]): Registry {
  const byId = new Map<string, RegistryEntry>();
  const byProvider = new Map<string, RegistryEntry[]>();

  const all = [
    ...(enabledProviders.includes('anthropic') ? anthropic : []),
    ...(enabledProviders.includes('openai') ? openai : []),
  ];

  for (const entry of all) {
    byId.set(entry.id, entry);
    const providerEntries = byProvider.get(entry.provider) ?? [];
    providerEntries.push(entry);
    byProvider.set(entry.provider, providerEntries);
  }

  return { byId, byProvider };
}
```

---

## Hour 4 — Config validation + first construction tests

### 4.1 — Config type and validation (30 min)

Write `src/config.ts`:

```ts
import {
  EmptyCandidatePoolError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
} from './errors';
import { type Registry, buildRegistry } from './registry';

export interface ProviderApiConfig {
  apiKey: string;
  baseURL?: string;
}

export interface Config {
  providers: {
    anthropic?:  string | ProviderApiConfig;
    openai?:     string | ProviderApiConfig;
    google?:     string | ProviderApiConfig;
    openrouter?: string | ProviderApiConfig;
    local?:      boolean;
  };
  privacy?:  'local' | 'any';
  ambition?: 'default' | 'high';
  pin?:      string;
}

export interface ResolvedConfig {
  registry: Registry;
  providers: {
    anthropic?:  ProviderApiConfig;
    openai?:     ProviderApiConfig;
    google?:     ProviderApiConfig;
    openrouter?: ProviderApiConfig;
    local?:      true;
  };
  privacy:  'local' | 'any';
  ambition: 'default' | 'high';
  pin?:     string;
}

export function resolveConfig(input: Config): ResolvedConfig {
  const enabled: string[] = [];
  const providers: ResolvedConfig['providers'] = {};

  for (const [name, value] of Object.entries(input.providers ?? {})) {
    if (value === undefined) continue;

    if (name === 'local') {
      if (typeof value !== 'boolean') {
        throw new InvalidProviderConfigError(name, `expected boolean, received ${typeof value}`);
      }
      if (value) {
        providers.local = true;
        enabled.push('webllm');
      }
      continue;
    }

    // Cloud providers
    if (typeof value === 'boolean') {
      throw new InvalidProviderConfigError(name, `requires credentials, received boolean. Use a string API key or { apiKey: '...' }.`);
    }
    if (typeof value === 'string') {
      providers[name as 'anthropic'] = { apiKey: value };
      enabled.push(name);
    } else if (typeof value === 'object' && value !== null && 'apiKey' in value) {
      providers[name as 'anthropic'] = value as ProviderApiConfig;
      enabled.push(name);
    } else {
      throw new InvalidProviderConfigError(name, `expected string | { apiKey: string }, received ${typeof value}`);
    }
  }

  if (enabled.length === 0) {
    throw new NoProvidersError();
  }

  const registry = buildRegistry(enabled);
  const privacy = input.privacy ?? 'any';
  const ambition = input.ambition ?? 'default';

  if (privacy === 'local' && !providers.local) {
    throw new EmptyCandidatePoolError("privacy: 'local' requires local: true in providers");
  }

  if (input.pin && !registry.byId.has(input.pin)) {
    throw new MissingPinnedModelError(input.pin);
  }

  return {
    registry,
    providers,
    privacy,
    ambition,
    ...(input.pin !== undefined && { pin: input.pin }),
  };
}
```

### 4.2 — Construction tests (30 min)

Write `tests/config.test.ts` with full coverage of construction errors. At least these cases:

```ts
import { describe, expect, it } from 'bun:test';
import { resolveConfig } from '../src/config';

describe('resolveConfig', () => {
  it('throws NoProvidersError when providers is empty', () => {
    expect(() => resolveConfig({ providers: {} })).toThrow('NoProvidersError');
  });

  it('throws InvalidProviderConfigError when cloud provider is true', () => {
    expect(() => resolveConfig({ providers: { anthropic: true as never } }))
      .toThrow(/InvalidProviderConfigError.*requires credentials/);
  });

  it('throws InvalidProviderConfigError when local is a string', () => {
    expect(() => resolveConfig({ providers: { local: 'sk-…' as never } }))
      .toThrow(/InvalidProviderConfigError.*expected boolean/);
  });

  it('accepts string shorthand for cloud provider', () => {
    const r = resolveConfig({ providers: { anthropic: 'sk-test' } });
    expect(r.providers.anthropic).toEqual({ apiKey: 'sk-test' });
  });

  it('accepts full config object for cloud provider', () => {
    const r = resolveConfig({ providers: { anthropic: { apiKey: 'sk-test', baseURL: 'https://x' } } });
    expect(r.providers.anthropic?.baseURL).toBe('https://x');
  });

  it('throws EmptyCandidatePoolError when privacy: local without local provider', () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test' }, privacy: 'local' }))
      .toThrow('EmptyCandidatePoolError');
  });

  it('throws MissingPinnedModelError when pin references unknown id', () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test' }, pin: 'unknown/model' }))
      .toThrow('MissingPinnedModelError');
  });

  it('accepts pin to a model in the configured registry', () => {
    const r = resolveConfig({
      providers: { anthropic: 'sk-test' },
      pin: 'anthropic/claude-haiku-4-5',
    });
    expect(r.pin).toBe('anthropic/claude-haiku-4-5');
  });

  it('defaults: privacy=any, ambition=default', () => {
    const r = resolveConfig({ providers: { anthropic: 'sk-test' } });
    expect(r.privacy).toBe('any');
    expect(r.ambition).toBe('default');
  });
});
```

Run `bun test`. All ~9 tests should pass. Run `bun run typecheck` — should pass clean.

---

## End of session — checkpoint

By the end of Hour 4 (~3-4 hours from start), the following should hold:

- `bun run ci` passes (lint + typecheck + test + build).
- `git log` shows 2-3 commits along these lines:
  - `chore: initial repo setup, toolchain, package.json`
  - `feat: Signal<T> primitive + Svelte adapter + tests`
  - `feat: Config validation + Registry skeleton + construction error tests`
- Total tests passing: ~20.
- Working tree clean.

**Stretch goals (Hours 5-6 if energy remains):**

- Start `src/pipeline/capability.ts`. Read v10 lines 107-115 for the rules. Write capability inference from a fake `doGenerate` options shape (no real AI SDK integration yet — that's tomorrow). Property tests covering each rule.
- Start `src/pipeline/policy.ts`. Privacy + ambition filtering on registry entries.

If time runs out, that's fine. The architectural-proof slice (capability inference + ranking + failover with two real cloud candidates) is the next session's goal.

## What this session deliberately does NOT do

To keep scope tight:

- No real AI SDK provider integration. Mock providers and `doGenerate` shapes only.
- No registry refresh script. The 8 hardcoded entries are enough for testing.
- No streaming. Pure non-streaming until Slice 1 lands.
- No WebLLM. Slice 2 territory.
- No `with()` or `candidates`. Slice 5 territory.
- No README writing. Slice 7.

## Notes for the cold-start agent

- This session's output is the foundation for `IMPLEMENTATION_PLAN.md`'s Slice 1. Subsequent sessions continue Slice 1 (capability inference, ranking, health, real provider integration, failover) and proceed in slice order.
- If toolchain steps fail (e.g., `tsgo` not available, `ai` peer dep not yet at v6 stable), document the workaround in `docs/DESIGN_DECISIONS.md` and proceed with the fallback (`tsc --noEmit`, latest v6 pre-release, etc.).
- The tone of the implementation should match llm-pick's: terse comments only when WHY is non-obvious, no narrative documentation, tests that exercise contracts not implementation details.
- When in doubt about design questions, the source of truth is `DESIGN_PROPOSAL10.md`. Other proposal files (v1-v9) are historical iterations and can be ignored.
