#!/usr/bin/env bun
/**
 * Verify each cloud adapter's catalog against the provider's own
 * `/models` listing endpoint. Catches:
 *
 *   - id renames / deprecations (entry not found at provider)
 *   - contextWindow drift (provider doc'd different number than catalog)
 *   - tools capability mismatch (catalog says tools=true but provider
 *     does NOT advertise tool calling for this route — silent wrong
 *     routing on tool-using calls)
 *   - vision capability mismatch (same shape as tools)
 *
 * Quality scores are NOT verifiable here — providers don't publish
 * leaderboard rankings via their listing endpoint. Quality is
 * editorial-from-public-benchmarks per adapter file comments and
 * lives outside this script's scope.
 *
 * Provider probes:
 *
 *   - Each probe knows one provider's listing URL, auth requirement,
 *     and how to extract normalized facts from the response shape.
 *   - Probes for auth-required providers skip silently when the
 *     relevant env var is unset — verification stays opt-in per
 *     provider.
 *   - OpenRouter's `/models` listing is public (no auth) so it
 *     always runs; covers the largest single-provider catalog in
 *     the library.
 *
 * Adding a new provider probe:
 *   1. Append to PROVIDER_PROBES with id + listingUrl + authEnv.
 *   2. Write a Valibot schema for the provider's response shape.
 *   3. Implement `extract(raw)` that maps response → Map<suffix,
 *      RemoteFacts>. The suffix matches what the adapter's catalog
 *      ids would expose AFTER stripping the `<provider>/` prefix.
 *
 * Usage:
 *   bun run scripts/verify-catalogs.ts
 *   bun run scripts/verify-catalogs.ts --provider openrouter
 *
 * Exit codes:
 *   0  every fact verified or unverifiable
 *   1  one or more mismatches found
 *   2  network or schema error fetching a listing
 */
import * as v from 'valibot';
import { ADAPTERS } from '../src/adapters';
import type { RegistryEntry } from '../src/registry';

interface RemoteFacts {
  contextWindow?: number;
  tools?: boolean;
  vision?: boolean;
}

interface ProviderProbe {
  id: string;
  listingUrl: string;
  /** Env var holding the API key. `null` when listing is public. */
  authEnv: string | null;
  extract(raw: unknown): Map<string, RemoteFacts>;
}

// ---- OpenRouter ----------------------------------------------------------

const OpenRouterModelSchema = v.object({
  id: v.string(),
  context_length: v.optional(v.number()),
  architecture: v.optional(
    v.object({
      input_modalities: v.optional(v.array(v.string())),
    }),
  ),
  supported_parameters: v.optional(v.array(v.string())),
});
const OpenRouterListSchema = v.object({
  data: v.array(OpenRouterModelSchema),
});

function extractOpenRouter(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(OpenRouterListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed.data) {
    const facts: RemoteFacts = {};
    if (m.context_length !== undefined) facts.contextWindow = m.context_length;
    if (m.supported_parameters !== undefined) facts.tools = m.supported_parameters.includes('tools');
    const modalities = m.architecture?.input_modalities;
    if (modalities !== undefined) facts.vision = modalities.includes('image');
    out.set(m.id, facts);
  }
  return out;
}

// ---- GitHub Models -------------------------------------------------------
// GitHub Models catalog at /catalog/models is PUBLIC (no auth) and
// returns a top-level array (not wrapped in { data }). Rich metadata
// per entry: capabilities[] (look for 'tool-calling'),
// supported_input_modalities[] (look for 'image'),
// limits.max_input_tokens.

const GitHubModelSchema = v.object({
  id: v.string(),
  capabilities: v.optional(v.array(v.string())),
  supported_input_modalities: v.optional(v.array(v.string())),
  limits: v.optional(
    v.object({
      max_input_tokens: v.optional(v.number()),
    }),
  ),
});
const GitHubListSchema = v.array(GitHubModelSchema);

function extractGitHub(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(GitHubListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed) {
    const facts: RemoteFacts = {};
    if (m.limits?.max_input_tokens !== undefined) facts.contextWindow = m.limits.max_input_tokens;
    if (m.capabilities !== undefined) facts.tools = m.capabilities.includes('tool-calling');
    if (m.supported_input_modalities !== undefined) facts.vision = m.supported_input_modalities.includes('image');
    out.set(m.id, facts);
  }
  return out;
}

// ---- Groq / Cerebras / NVIDIA / SambaNova / Hyperbolic -------------------
// Each uses the OpenAI-wire `/v1/models` shape: { data: [{ id, ... }, ...] }.
// Most extra capability metadata (tools, vision, context) is provider-
// specific in shape; for now only id existence is checked. Refine the
// extractor when verifying a specific provider's facts becomes needed.

const OpenAIWireListSchema = v.object({
  data: v.array(
    v.object({
      id: v.string(),
    }),
  ),
});

/**
 * Default extractor for OpenAI-wire-compatible listings: id existence
 * only. Providers that expose richer metadata in their `/models`
 * response should get their own typed extractor (see OpenRouter,
 * GitHub).
 */
function extractIdsOnly(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(OpenAIWireListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed.data) out.set(m.id, {});
  return out;
}

const PROVIDER_PROBES: readonly ProviderProbe[] = [
  {
    id: 'openrouter',
    listingUrl: 'https://openrouter.ai/api/v1/models',
    authEnv: null,
    extract: extractOpenRouter,
  },
  {
    id: 'groq',
    listingUrl: 'https://api.groq.com/openai/v1/models',
    authEnv: 'GROQ_API_KEY',
    extract: extractIdsOnly,
  },
  {
    id: 'cerebras',
    listingUrl: 'https://api.cerebras.ai/v1/models',
    authEnv: 'CEREBRAS_API_KEY',
    extract: extractIdsOnly,
  },
  {
    // GitHub Models catalog is public — no token needed for listing.
    id: 'github',
    listingUrl: 'https://models.github.ai/catalog/models',
    authEnv: null,
    extract: extractGitHub,
  },
  {
    id: 'nvidia',
    listingUrl: 'https://integrate.api.nvidia.com/v1/models',
    authEnv: 'NVIDIA_API_KEY',
    extract: extractIdsOnly,
  },
  {
    id: 'sambanova',
    listingUrl: 'https://api.sambanova.ai/v1/models',
    authEnv: 'SAMBANOVA_API_KEY',
    extract: extractIdsOnly,
  },
  {
    id: 'hyperbolic',
    listingUrl: 'https://api.hyperbolic.xyz/v1/models',
    authEnv: 'HYPERBOLIC_API_KEY',
    extract: extractIdsOnly,
  },
];

// ---- diff + reporter -----------------------------------------------------

type DiffField = 'missing' | 'contextWindow' | 'tools' | 'vision';
interface Diff {
  entry: string;
  field: DiffField;
  expected?: unknown;
  actual?: unknown;
}

/**
 * The router calls `provider.languageModel(suffix)` where suffix is
 * everything after the first slash in ModelId. Provider's listing
 * uses that same suffix as the model id (e.g. OpenRouter returns
 * 'deepseek/deepseek-chat-v3-0324:free' which is the suffix of
 * 'openrouter/deepseek/deepseek-chat-v3-0324:free').
 */
function suffix(fullId: string): string {
  const slash = fullId.indexOf('/');
  return slash === -1 ? fullId : fullId.slice(slash + 1);
}

function diffEntry(entry: RegistryEntry, remote: RemoteFacts): readonly Diff[] {
  const out: Diff[] = [];
  if (remote.contextWindow !== undefined && remote.contextWindow !== entry.capabilities.contextWindow) {
    out.push({
      entry: entry.id,
      field: 'contextWindow',
      expected: entry.capabilities.contextWindow,
      actual: remote.contextWindow,
    });
  }
  if (remote.tools !== undefined && remote.tools !== entry.capabilities.tools) {
    out.push({ entry: entry.id, field: 'tools', expected: entry.capabilities.tools, actual: remote.tools });
  }
  if (remote.vision !== undefined && remote.vision !== entry.capabilities.vision) {
    out.push({ entry: entry.id, field: 'vision', expected: entry.capabilities.vision, actual: remote.vision });
  }
  return out;
}

async function verifyOne(probe: ProviderProbe, catalog: readonly RegistryEntry[]): Promise<readonly Diff[]> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (probe.authEnv !== null) {
    const key = process.env[probe.authEnv];
    if (key === undefined || key.length === 0) {
      console.log(`SKIP  ${probe.id}: ${probe.authEnv} not set`);
      return [];
    }
    headers.Authorization = `Bearer ${key}`;
  }
  let raw: unknown;
  try {
    const r = await fetch(probe.listingUrl, { headers });
    if (!r.ok) {
      console.log(`ERROR ${probe.id}: HTTP ${r.status} ${r.statusText} fetching ${probe.listingUrl}`);
      process.exitCode = 2;
      return [];
    }
    raw = await r.json();
  } catch (err) {
    console.log(`ERROR ${probe.id}: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
    return [];
  }
  let remote: Map<string, RemoteFacts>;
  try {
    remote = probe.extract(raw);
  } catch (err) {
    console.log(`ERROR ${probe.id}: response shape unexpected — ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
    return [];
  }
  const diffs: Diff[] = [];
  for (const entry of catalog) {
    const sfx = suffix(entry.id);
    const remoteFacts = remote.get(sfx);
    if (remoteFacts === undefined) {
      diffs.push({ entry: entry.id, field: 'missing' });
      continue;
    }
    diffs.push(...diffEntry(entry, remoteFacts));
  }
  if (diffs.length === 0) {
    console.log(`OK    ${probe.id}: ${catalog.length} entries verified`);
  } else {
    console.log(`DIFF  ${probe.id}: ${diffs.length} mismatch${diffs.length === 1 ? '' : 'es'}`);
    for (const d of diffs) {
      if (d.field === 'missing') {
        console.log(`        ${d.entry}: NOT FOUND at provider (renamed or deprecated?)`);
      } else {
        console.log(`        ${d.entry}: ${d.field} catalog=${String(d.expected)} remote=${String(d.actual)}`);
      }
    }
  }
  return diffs;
}

// ---- main ----------------------------------------------------------------

const filterArg = (() => {
  const i = process.argv.indexOf('--provider');
  return i === -1 ? null : process.argv[i + 1];
})();

async function main(): Promise<void> {
  let total = 0;
  for (const probe of PROVIDER_PROBES) {
    if (filterArg !== null && filterArg !== probe.id) continue;
    const adapter = ADAPTERS.find((a) => a.id === probe.id);
    if (adapter === undefined || adapter.kind !== 'cloud') {
      console.log(`SKIP  ${probe.id}: adapter not registered or not a cloud adapter`);
      continue;
    }
    const diffs = await verifyOne(probe, adapter.catalog);
    total += diffs.length;
  }
  if (total === 0 && process.exitCode !== 2) {
    console.log('\nAll catalogs match upstream (or verification deferred to env-keyed providers).');
  } else if (total > 0) {
    console.log(`\n${total} mismatch${total === 1 ? '' : 'es'} across catalogs — adapter files need updating.`);
    process.exitCode = 1;
  }
}

await main();
