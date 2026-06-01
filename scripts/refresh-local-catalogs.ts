#!/usr/bin/env bun
/**
 * Auto-curate src/adapters/{webllm,transformers-js}-catalog.json by
 * iterating `benchmarks.json` as the model universe and asking each
 * adapter "can you serve this base id?".
 *
 * `benchmarks.json` is the single source of truth for "models the
 * library knows about". Each adapter pipeline emits at most one entry
 * per benchmarked base id:
 *
 *   webllm: build an inverse index of MLC's `prebuiltAppConfig` keyed
 *     by derived baseModelId, then for each benchmarked base id pick
 *     the smallest-VRAM matching MLC variant. Skip when MLC has no
 *     match. Group picks by VRAM tier; emit highest-quality per tier.
 *
 *   transformers-js: for each benchmarked base id, probe HF for a
 *     canonical ONNX mirror (follow 307s; try `-ONNX` suffix, no-suffix,
 *     upstream-baseId variants). Inspect repo for architecture +
 *     onnx file size; derive operational metadata via a GQA-aware
 *     KV-cache formula + calibrated activation overhead. Group picks
 *     by VRAM tier; emit highest-quality per tier.
 *
 * Output shape matches CatalogJsonSchema in src/adapters/catalog.ts
 * plus the local-specific fields (sizeMB, vramMB, peakMemoryMB,
 * slowOnCpu, baseModelId).
 *
 * Usage:
 *   bun run scripts/refresh-local-catalogs.ts           # writes JSON
 *   bun run scripts/refresh-local-catalogs.ts --dry-run # prints, doesn't write
 *
 * Adding a new model to the library = add its base id to
 * benchmarks.json (run refresh-benchmarks). If MLC or onnx-community
 * has it, it appears in the relevant catalog automatically on the
 * next refresh.
 *
 * ## Editorial surface — single-file audit
 *
 * Per-model editorial: ZERO. Every model decision derives from
 * benchmarks.json ∩ upstream-runtime-catalog.
 *
 * Global constants (knobs applied uniformly):
 *   - NAMING_MAP: MLC slug → HF base id reverse mapping (16 family
 *     prefixes). Required because MLC strips creator from model_id.
 *   - VRAM_TIERS: 5 bands shared by both pipelines. Caps "one per
 *     band" so the catalog stays small and meaningful.
 *   - ONNX_RUNTIME_SUFFIX: regex of HF mirror variant suffixes
 *     (-ONNX, -onnx-web, -onnx-web-gqa, -ONNX-GQA, -ONNX-MHA,
 *     -GENAI-ONNX). Used by buildOnnxCommunityIndex's canonical-
 *     mirror check.
 *   - Q4F16_1_PENALTY (webllm) / ONNX_Q4F16_PENALTY (transformers-js):
 *     accuracy loss vs un-quantized base. 10% / 5%. Empirical from
 *     MLC + transformers.js literature.
 *   - ROUTING_EFFECTIVE_CTX = 4096: context size assumed when
 *     deriving peakMemoryMB. Higher requested contexts use the
 *     context-aware gate at routing time (kvBytesPerCtxToken).
 *   - ACTIVATION_MULT = 1.8, PEAK_RUNTIME_BASE_MB = 200: empirical
 *     calibration of ONNX runtime memory overhead. Calibrated on
 *     Llama-3.2-1B + Qwen2.5-1.5B at 4096 ctx.
 *
 * Everything else is structural (HF API shape, MLC catalog shape,
 * benchmark coverage, fit gates). Auditable at a glance.
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ModelRecord } from '@mlc-ai/web-llm';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import * as v from 'valibot';
import { benchmarkedBaseModelIds, qualityInfoFor } from '../src/registry/quality';

const HfTreeEntrySchema = v.object({
  type: v.picklist(['file', 'directory']),
  path: v.string(),
  size: v.exactOptional(v.number()),
});
const HfTreeSchema = v.array(HfTreeEntrySchema);

const HfModelConfigSchema = v.object({
  hidden_size: v.number(),
  num_hidden_layers: v.number(),
  num_attention_heads: v.number(),
  num_key_value_heads: v.optional(v.number()),
  head_dim: v.optional(v.number()),
  max_position_embeddings: v.number(),
});

const REPO_ROOT = resolve(import.meta.dir, '..');
const WEBLLM_CATALOG_PATH = resolve(REPO_ROOT, 'src/adapters/webllm-catalog.json');
const TRANSFORMERS_JS_CATALOG_PATH = resolve(REPO_ROOT, 'src/adapters/transformers-js-catalog.json');

/**
 * MLC strips creator from model_id; we restore it via family-prefix
 * conventions. Adding a new model family means adding one entry here.
 * This is naming convention metadata — structural, not quality judgment.
 *
 * Pattern matching is order-sensitive within each entry: first regex
 * to match wins. Listed in rough specificity order so e.g. `Qwen2.5-`
 * is matched before generic `Qwen` (though we don't have a generic
 * fallback today).
 */
const NAMING_MAP: ReadonlyArray<{ pattern: RegExp; creator: string }> = [
  { pattern: /^Llama-3/, creator: 'meta-llama' },
  { pattern: /^Mistral-/, creator: 'mistralai' },
  { pattern: /^Ministral-/, creator: 'mistralai' },
  { pattern: /^Qwen2(\.5|-)/, creator: 'Qwen' },
  { pattern: /^Qwen3-/, creator: 'Qwen' },
  { pattern: /^Phi-/, creator: 'microsoft' },
  { pattern: /^gemma-2/, creator: 'google' },
  { pattern: /^gemma3-/, creator: 'google' },
  { pattern: /^SmolLM2/, creator: 'HuggingFaceTB' },
  { pattern: /^OLMo-/, creator: 'allenai' },
  { pattern: /^Hermes-3-Llama/, creator: 'NousResearch' },
  { pattern: /^Hermes-2-Pro-Llama/, creator: 'NousResearch' },
  { pattern: /^Hermes-2-Theta-Llama/, creator: 'NousResearch' },
  { pattern: /^Hermes-2-Pro-Mistral/, creator: 'NousResearch' },
  { pattern: /^DeepSeek-R1-Distill-Qwen/, creator: 'deepseek-ai' },
  { pattern: /^DeepSeek-R1-Distill-Llama/, creator: 'deepseek-ai' },
];

/**
 * Strip the MLC quantization suffix (`-q4f16_1-MLC` or `-q4f16_1-MLC-1k`)
 * to recover the un-quantized base model name as it appears on
 * HuggingFace.
 */
function stripMlcSuffix(mlcModelId: string): string {
  return mlcModelId.replace(/-q\df\d+_\d+-MLC(-\w+)?$/, '');
}

function deriveBaseModelId(mlcModelId: string): string | null {
  const stripped = stripMlcSuffix(mlcModelId);
  for (const { pattern, creator } of NAMING_MAP) {
    if (pattern.test(stripped)) return `${creator}/${stripped}`;
  }
  return null;
}

/**
 * Bands picked to match the spread published by upstreams (MLC's
 * prebuiltAppConfig + onnx-community's transformers.js exports) — at
 * time of writing there are clusters around ~300 MB (mobile-class),
 * ~800 MB / ~1.1 GB (small), ~1.6 GB (small-mid), ~2.2 GB (mid), ~4.5 GB
 * (large), ~5+ GB (very large). Finer bands at the small end give
 * mobile-class devices a real choice; coarser bands at the large end
 * avoid near-duplicates. Both refresh pipelines share these tiers.
 */
const VRAM_TIERS: ReadonlyArray<{ name: string; maxMB: number }> = [
  { name: 'sub-500MB', maxMB: 500 },
  { name: '500MB-1.2GB', maxMB: 1200 },
  { name: '1.2-2GB', maxMB: 2000 },
  { name: '2-3.5GB', maxMB: 3500 },
  { name: '3.5-8GB', maxMB: 8000 },
];

interface CandidateEntry {
  readonly mlcModelId: string;
  readonly baseModelId: string;
  readonly quality: number;
  readonly qualitySource: 'aa' | 'hf-blend' | 'editorial' | 'unknown';
  readonly vramMB: number;
  readonly contextWindow: number;
  readonly lowResourceRequired: boolean;
  /**
   * From HF config.json — used to compute kvBytesPerCtxToken +
   * peakMemoryMB. Optional: gated upstreams (Meta Llama, etc.) return
   * 401 on the config fetch. Catalog still includes the entry but
   * with no per-token memory derivation — same posture as the
   * pre-1.x catalog had for every webllm entry.
   */
  readonly config?: HfModelConfig;
}

/**
 * Build an inverse index from baseModelId → MLC records that match it
 * (q4f16_1, instruction-tuned, non-specialty, vram declared). A base
 * model can have multiple MLC variants (e.g. `-MLC` 4k-context and
 * `-MLC-1k` short-context); both go in the bucket. Caller picks one
 * per bucket downstream (smallest VRAM first).
 */
function indexMlcByBaseModel(records: readonly ModelRecord[]): Map<string, ModelRecord[]> {
  const out = new Map<string, ModelRecord[]>();
  for (const r of records) {
    if (!r.model_id.includes('q4f16_1')) continue;
    if (!/(-Instruct-|-instruct-|-it-)/.test(r.model_id)) continue;
    if (/-vision-/i.test(r.model_id) || /-vl-/i.test(r.model_id)) continue;
    if (/-Math-/i.test(r.model_id) || /-Coder-/i.test(r.model_id)) continue;
    if (typeof r.vram_required_MB !== 'number') continue;
    const baseModelId = deriveBaseModelId(r.model_id);
    if (baseModelId === null) continue;
    const bucket = out.get(baseModelId) ?? [];
    bucket.push(r);
    out.set(baseModelId, bucket);
  }
  return out;
}

/**
 * Resolve a benchmark base id to a webllm candidate entry. Returns
 * null when no MLC record matches the base id — meaning MLC doesn't
 * ship a quantized variant of this base model (yet). Picks the
 * smallest-VRAM MLC variant when multiple exist, since smaller-VRAM
 * is more portable; larger-VRAM consumers can still reach a specific
 * model_id via pin.
 */
async function resolveWebllmCandidate(
  baseModelId: string,
  mlcIndex: Map<string, ModelRecord[]>,
): Promise<CandidateEntry | null> {
  const records = mlcIndex.get(baseModelId);
  if (records === undefined || records.length === 0) return null;
  const info = qualityInfoFor(baseModelId);
  if (info === null) return null; // benchmarks.json was the iteration source, so this should never hit
  records.sort((a, b) => (a.vram_required_MB ?? 0) - (b.vram_required_MB ?? 0));
  const chosen = records[0];
  if (chosen === undefined || typeof chosen.vram_required_MB !== 'number') return null;
  // Fetch the upstream HF config so the catalog can declare the
  // native contextWindow + carry architecture fields the
  // context-aware memory gate needs. Some upstreams (Meta Llama)
  // gate the config behind HF auth — 401 → continue without the
  // config; the catalog entry still ships, just lacks per-token
  // memory derivation.
  let config: HfModelConfig | undefined;
  try {
    config = await fetchHfConfig(baseModelId);
  } catch (e) {
    console.log(
      `  webllm ${baseModelId}: HF config unavailable (${e instanceof Error ? e.message : String(e)}) — entry kept without arch fields`,
    );
  }
  // contextWindow precedence:
  //   1. HF native max_position_embeddings (capped at WEBLLM_CONTEXT_CAP)
  //      — the bug-report-prescribed source of truth; MLC accepts
  //      any context_window_size at engineConfig time.
  //   2. MLC's `overrides.context_window_size` — used only when HF
  //      config is gated (Meta Llama, Google Gemma), since we can't
  //      check the native ceiling.
  //   3. 4096 — both upstreams unavailable; safe pre-1.x default.
  //
  // Going to the full native window (131k for Llama-3.2) would crash
  // MLC on init for any browser-class GPU — KV at 131k tokens
  // exceeds the 1 GB Firefox cap. WEBLLM_CONTEXT_CAP holds the
  // memory cost predictable while still giving consumers 4× more
  // context than the legacy 4k default.
  const mlcCap = chosen.overrides?.context_window_size;
  const contextWindow =
    config !== undefined
      ? Math.min(config.max_position_embeddings, WEBLLM_CONTEXT_CAP)
      : mlcCap !== undefined
        ? mlcCap
        : 4096;
  return {
    mlcModelId: chosen.model_id,
    baseModelId,
    quality: info.quality,
    qualitySource: info.qualitySource,
    vramMB: chosen.vram_required_MB,
    contextWindow,
    lowResourceRequired: chosen.low_resource_required === true,
    ...(config !== undefined && { config }),
  };
}

/**
 * Upper bound on contextWindow when MLC's catalog doesn't publish a
 * tested value. Browser-class GPUs have ~1-4 GB of buffer; KV cache
 * at the model's full native window (often 131k for modern Llama /
 * Qwen) would exceed that on init. 16384 is a pragmatic ceiling
 * that gives consumers 4× the legacy 4k default without risking
 * MLC OOM at engine construction. Revisit when per-call dynamic
 * context plumbing lands (currently MLC's window is fixed at engine
 * init time).
 */
const WEBLLM_CONTEXT_CAP = 16384;

/**
 * For each VRAM tier band, pick the highest-quality candidate that
 * fits. Returns at most one per tier. Tier ordering is descending
 * (smallest VRAM first) so the output JSON is naturally sorted by
 * model size.
 */
function pickPerTier(candidates: readonly CandidateEntry[]): CandidateEntry[] {
  const picks: CandidateEntry[] = [];
  let prevMax = 0;
  for (const tier of VRAM_TIERS) {
    const inBand = candidates.filter((c) => c.vramMB > prevMax && c.vramMB <= tier.maxMB);
    if (inBand.length === 0) {
      prevMax = tier.maxMB;
      continue;
    }
    // Sort by quality desc; ties broken by smaller VRAM first.
    inBand.sort((a, b) => b.quality - a.quality || a.vramMB - b.vramMB);
    const top = inBand[0];
    if (top !== undefined) picks.push(top);
    prevMax = tier.maxMB;
  }
  return picks;
}

/**
 * Quantization penalty for q4f16_1 vs un-quantized base model.
 * Empirical literature (MLC, Llama.cpp benchmarks) reports 5–10% accuracy
 * loss; we use 10% as a conservative routing penalty so ai-router prefers
 * the cloud original when both are available.
 */
const Q4F16_1_PENALTY = 0.1;

/**
 * Output shape matches the cloud `CatalogJsonSchema` in
 * src/adapters/catalog.ts — adapters share one toRegistryEntry path.
 * Local-specific fields (sizeMB, vramMB) are present here, absent
 * in cloud catalogs.
 */
interface WebllmCatalogEntry {
  readonly id: string;
  readonly baseModelId: string;
  readonly quality: number;
  readonly qualitySource: 'aa' | 'hf-blend' | 'editorial' | 'unknown';
  readonly contextWindow: number;
  readonly tools: boolean;
  readonly vision: boolean;
  readonly costTier: 'free';
  readonly frontier: false;
  readonly typicalFirstTokenMs: number;
  readonly sizeMB: number;
  readonly vramMB: number;
  // Per-token memory derivation present only when HF config was
  // accessible (gated upstreams omit it; consumer pin still works).
  readonly peakMemoryMB?: number;
  readonly peakMemoryConfidence?: 'extrapolated';
  readonly kvBytesPerCtxToken?: number;
}

/**
 * Heuristic first-token latency from VRAM size. WebLLM first-token times
 * scale roughly linearly with model size at fixed quantisation on a
 * given GPU; these numbers are mid-range estimates from MLC's own
 * benchmarks on M2 / RTX 4090 class hardware. Real consumer latency
 * varies with device; consumers needing exact numbers run their own
 * measurement and override via Config.quality (which can stand in
 * for typicalFirstTokenMs ranking when needed).
 */
function estimateFirstTokenMs(vramMB: number): number {
  if (vramMB < 1000) return 250;
  if (vramMB < 2000) return 300;
  if (vramMB < 3000) return 400;
  if (vramMB < 5000) return 600;
  return 1000;
}

function toCatalogEntry(c: CandidateEntry): WebllmCatalogEntry {
  const sizeMB = Math.round(c.vramMB * 0.85);
  const base: WebllmCatalogEntry = {
    id: `webllm/${c.mlcModelId}`,
    baseModelId: c.baseModelId,
    quality: Number((c.quality * (1 - Q4F16_1_PENALTY)).toFixed(3)),
    qualitySource: c.qualitySource,
    contextWindow: c.contextWindow,
    tools: true,
    vision: false,
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: estimateFirstTokenMs(c.vramMB),
    // MLC's vram_required_MB is the GPU buffer required. The on-disk
    // model size is typically ~85% of vram (the rest is runtime
    // overhead). Good-enough estimate; refresh script logs both.
    sizeMB,
    vramMB: Math.round(c.vramMB),
  };
  if (c.config === undefined) return base;
  // Per-token memory derivation only when HF config was accessible.
  // Same formula as transformers-js — weights + activation overhead +
  // KV + runtime base — keeps both runtimes comparable in
  // fitsMemoryBudgetAtCtx ranking.
  const kvBytesPerCtxToken =
    2 * c.config.num_hidden_layers * c.config.num_key_value_heads * c.config.head_dim * FP16_BYTES;
  const kvCacheMB = Math.round((kvBytesPerCtxToken * ROUTING_EFFECTIVE_CTX) / 1024 / 1024);
  const activationsMB = Math.round(sizeMB * ACTIVATION_MULT);
  const peakMemoryMB = sizeMB + activationsMB + kvCacheMB + PEAK_RUNTIME_BASE_MB;
  return { ...base, peakMemoryMB, peakMemoryConfidence: 'extrapolated', kvBytesPerCtxToken };
}

/**
 * ONNX-mirror runtime suffixes that an onnx-community repo name may
 * end with. Stripped before the canonical-mirror check so that
 * `Llama-3.2-1B-Instruct-ONNX` is recognised as a mirror of base
 * `Llama-3.2-1B-Instruct`. The canonical-mirror check + inspectRepo's
 * "needs /onnx subdir with q4 variant" requirement together filter
 * out Windows-only runtimes (DirectML, GenAI-INT), derivative
 * fine-tunes (gemma-2-2b-jpn-it), and spam — without needing a name
 * deny-list. Benchmark coverage gate filters the rest.
 */
const ONNX_RUNTIME_SUFFIX = /(?:-ONNX(?:-GQA|-MHA)?|-onnx-web(?:-gqa)?|-GENAI-ONNX)$/i;

const HfSearchEntrySchema = v.object({
  id: v.string(),
  tags: v.optional(v.array(v.string()), []),
});
const HfSearchSchema = v.array(HfSearchEntrySchema);

interface ResolvedOnnxRepo {
  readonly catalogPath: string; // e.g. "onnx-community/Llama-3.2-1B-Instruct-ONNX"
  readonly config: HfModelConfig;
  readonly onnxBytes: number; // smallest q4-class ONNX variant
}

interface HfModelConfig {
  readonly hidden_size: number;
  readonly num_hidden_layers: number;
  readonly num_attention_heads: number;
  readonly num_key_value_heads: number;
  readonly head_dim: number;
  readonly max_position_embeddings: number;
}

interface HfTreeEntry {
  readonly type: 'file' | 'directory';
  readonly path: string;
  readonly size?: number;
}

async function hfGet(path: string): Promise<Response> {
  const res = await fetch(`https://huggingface.co${path}`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HF GET ${path} → ${res.status}`);
  return res;
}

/**
 * Build a one-shot lookup table from baseModelId → canonical
 * onnx-community repo path. Single HF search query (~500 results)
 * vs HEAD-per-benchmark-id (~5000 × 3 = 15000 calls). Same end
 * result; orders-of-magnitude faster + within HF rate limits.
 *
 * Extracts baseModelId from the `base_model:` tag (when present) or
 * derives it from the repo name via NAMING_MAP — fallback used by a
 * minority of mirrors that don't carry the tag (e.g. SmolLM2-ONNX).
 *
 * Dedupes by baseModelId: when multiple variants exist (e.g.
 * `*-ONNX`, `*-onnx-web`, `*-onnx-web-gqa`), prefer the canonical
 * `-ONNX` suffix.
 */
async function buildOnnxCommunityIndex(): Promise<Map<string, string>> {
  const url = '/api/models?author=onnx-community&library=transformers.js&limit=500';
  const raw = await (await hfGet(url)).json();
  const list = v.parse(HfSearchSchema, raw);
  const byBase = new Map<string, string>();
  for (const m of list) {
    const baseModelId = extractBaseModelIdFromSearch(m);
    if (baseModelId === null) continue;
    // Canonical-mirror check: the local repo name (sans runtime
    // suffix) must match the base model's name. Filters out
    // derivative variants like `onnx-community/gemma-2-2b-jpn-it`
    // which lists `google/gemma-2-2b-it` as its base_model but is a
    // Japanese fine-tune, not a canonical mirror.
    const localName = suffixOf(m.id).replace(ONNX_RUNTIME_SUFFIX, '');
    if (localName !== suffixOf(baseModelId)) continue;
    const prev = byBase.get(baseModelId);
    if (prev === undefined || onnxVariantRank(m.id) < onnxVariantRank(prev)) {
      byBase.set(baseModelId, m.id);
    }
  }
  return byBase;
}

function suffixOf(idOrPath: string): string {
  const slash = idOrPath.indexOf('/');
  return slash === -1 ? idOrPath : idOrPath.slice(slash + 1);
}

function extractBaseModelIdFromSearch(entry: v.InferOutput<typeof HfSearchEntrySchema>): string | null {
  for (const tag of entry.tags) {
    if (tag.startsWith('base_model:quantized:')) continue;
    if (tag.startsWith('base_model:')) return tag.slice('base_model:'.length);
  }
  const slash = entry.id.indexOf('/');
  if (slash === -1) return null;
  const localName = entry.id.slice(slash + 1).replace(ONNX_RUNTIME_SUFFIX, '');
  for (const { pattern, creator } of NAMING_MAP) {
    if (pattern.test(localName)) return `${creator}/${localName}`;
  }
  return null;
}

function onnxVariantRank(canonicalId: string): number {
  if (/-ONNX$/i.test(canonicalId)) return 0;
  if (/-onnx-web-gqa$/i.test(canonicalId)) return 1;
  if (/-onnx-web$/i.test(canonicalId)) return 2;
  return 3;
}

/**
 * Walk an HF repo tree (recursing one level into `onnx/`) and return
 * the smallest q4-class ONNX variant total bytes — what transformers-js
 * actually loads in a browser. Variants ranked: model_q4f16 (smallest,
 * default) > model_q4 > model_fp16 > model.
 */
async function findSmallestOnnxBytes(repoPath: string): Promise<number> {
  const variants: ReadonlyArray<{ prefix: string; rank: number }> = [
    { prefix: 'model_q4f16', rank: 1 },
    { prefix: 'model_q4', rank: 2 },
    { prefix: 'model_fp16', rank: 3 },
    { prefix: 'model', rank: 4 },
  ];
  const tree = await collectTree(repoPath);
  const sizesByVariant = new Map<string, number>();
  for (const f of tree) {
    if (f.type !== 'file' || f.size === undefined) continue;
    const name = f.path.replace(/^onnx\//, '');
    if (!name.endsWith('.onnx') && !name.includes('.onnx_data') && !name.includes('.onnx_data_')) continue;
    for (const v of variants) {
      if (name === `${v.prefix}.onnx` || name.startsWith(`${v.prefix}.onnx_data`)) {
        sizesByVariant.set(v.prefix, (sizesByVariant.get(v.prefix) ?? 0) + f.size);
        break;
      }
    }
  }
  for (const v of variants) {
    const total = sizesByVariant.get(v.prefix);
    if (total !== undefined && total > 0) return total;
  }
  throw new Error(`No ONNX variant found under ${repoPath}/onnx`);
}

async function collectTree(repoPath: string): Promise<readonly HfTreeEntry[]> {
  const topRaw = await (await hfGet(`/api/models/${repoPath}/tree/main`)).json();
  const top = v.parse(HfTreeSchema, topRaw);
  const out: HfTreeEntry[] = [...top];
  for (const e of top) {
    if (e.type === 'directory' && e.path === 'onnx') {
      const onnxRaw = await (await hfGet(`/api/models/${repoPath}/tree/main/onnx`)).json();
      out.push(...v.parse(HfTreeSchema, onnxRaw));
    }
  }
  return out;
}

/**
 * Fetch the architecture fields from an HF repo's config.json.
 * Shared between transformers-js (inspectRepo) and webllm (catalog
 * enrichment) since both runtimes need the same fields to derive
 * KV-cache size + context-aware memory.
 */
async function fetchHfConfig(repoPath: string): Promise<HfModelConfig> {
  const configRes = await hfGet(`/${repoPath}/resolve/main/config.json`);
  const configRaw = await configRes.json();
  const parsed = v.parse(HfModelConfigSchema, configRaw);
  // num_key_value_heads absent → no GQA, KV uses full attention heads.
  // head_dim absent → derive from hidden_size / num_attention_heads
  // (the convention every transformers config follows when head_dim
  // isn't published explicit).
  const num_key_value_heads = parsed.num_key_value_heads ?? parsed.num_attention_heads;
  const head_dim = parsed.head_dim ?? Math.floor(parsed.hidden_size / parsed.num_attention_heads);
  return {
    hidden_size: parsed.hidden_size,
    num_hidden_layers: parsed.num_hidden_layers,
    num_attention_heads: parsed.num_attention_heads,
    num_key_value_heads,
    head_dim,
    max_position_embeddings: parsed.max_position_embeddings,
  };
}

/**
 * Inspect a known-canonical onnx-community repo. Fetches config.json
 * for architecture fields and walks the file tree to find the smallest
 * q4-class ONNX variant size. Throws if the repo doesn't have the
 * expected transformers.js layout (no /onnx subdir with quantized
 * weights, or config.json missing required fields).
 */
async function inspectRepo(canonicalPath: string): Promise<ResolvedOnnxRepo> {
  const config = await fetchHfConfig(canonicalPath);
  const onnxBytes = await findSmallestOnnxBytes(canonicalPath);
  return { catalogPath: canonicalPath, config, onnxBytes };
}

/**
 * ONNX q4f16 quantization penalty vs un-quantized base — typically
 * 5% accuracy loss. Lighter than webllm's q4f16_1 (10%).
 */
const ONNX_Q4F16_PENALTY = 0.05;

/**
 * Routing-time context assumption used to derive peakMemoryMB. KV-cache
 * scales linearly with sequence length; routing decisions use this
 * mid-range value rather than each model's declared
 * `max_position_embeddings` (which can be 131k+, producing
 * unrepresentative 10+ GB peaks). Consumers asking for longer contexts
 * still pass the contextWindow gate; the peak-memory gate then drives
 * the routing decision against the device budget.
 */
const ROUTING_EFFECTIVE_CTX = 4096;

/**
 * Bytes per fp16 element — used for KV-cache size estimation.
 * transformers.js loads q4f16 by default, which keeps KV in fp16
 * regardless of weight quantization.
 */
const FP16_BYTES = 2;

/**
 * Activation overhead multiplier — empirical. ONNX runtime in-browser
 * holds dequantized weights for matmul scratch plus per-layer
 * intermediate states; on the calibration pair (Llama-3.2-1B and
 * Qwen2.5-1.5B at 4096 ctx) a ~1.8x weights-size activation budget
 * matches measured peaks (3173/3574 MB vs hand-measured 3000/3500 MB
 * — slight over-estimate, in the safe direction).
 */
const ACTIVATION_MULT = 1.8;
const PEAK_RUNTIME_BASE_MB = 200;

interface TransformersJsCatalogEntry {
  readonly id: string;
  readonly baseModelId: string;
  readonly quality: number;
  readonly qualitySource: 'aa' | 'hf-blend' | 'editorial' | 'unknown';
  readonly contextWindow: number;
  readonly tools: boolean;
  readonly vision: boolean;
  readonly costTier: 'free';
  readonly frontier: false;
  readonly typicalFirstTokenMs: number;
  readonly sizeMB: number;
  readonly vramMB: number;
  readonly peakMemoryMB: number;
  readonly peakMemoryConfidence: 'extrapolated';
  readonly kvBytesPerCtxToken: number;
  readonly slowOnCpu: true;
}

/**
 * Pick the highest-quality transformers-js candidate per VRAM tier —
 * exact mirror of webllm's pickPerTier rule. Keeps the catalog small
 * and meaningful: one "best" choice per memory bracket. Same VRAM_TIERS
 * constant feeds both pipelines so the picks line up between
 * runtimes.
 */
interface InspectedCandidate {
  readonly entry: TransformersJsCatalogEntry;
  readonly baseModelId: string;
}

function pickTransformersJsPerTier(inspected: readonly InspectedCandidate[]): InspectedCandidate[] {
  const picks: InspectedCandidate[] = [];
  let prevMax = 0;
  for (const tier of VRAM_TIERS) {
    const inBand = inspected.filter((c) => c.entry.vramMB > prevMax && c.entry.vramMB <= tier.maxMB);
    if (inBand.length > 0) {
      inBand.sort((a, b) => b.entry.quality - a.entry.quality || a.entry.vramMB - b.entry.vramMB);
      const top = inBand[0];
      if (top !== undefined) picks.push(top);
    }
    prevMax = tier.maxMB;
  }
  return picks;
}

function buildTransformersJsEntry(baseModelId: string, resolved: ResolvedOnnxRepo): TransformersJsCatalogEntry {
  const info = qualityInfoFor(baseModelId);
  // Same 'unknown' fallback as webllm: if no benchmark covers, land
  // in catalog with quality 0 — reachable, never preferred unless
  // overridden via Config.quality.
  const quality = info === null ? 0 : Number((info.quality * (1 - ONNX_Q4F16_PENALTY)).toFixed(3));
  const qualitySource = info === null ? 'unknown' : info.qualitySource;
  const sizeMB = Math.round(resolved.onnxBytes / 1024 / 1024);
  // KV cache is GQA-aware — modern Llama / Qwen models share K and V
  // across attention heads, so num_key_value_heads (not
  // num_attention_heads) drives the cache size. Bytes-per-token is
  // stored on the catalog entry for the routing-time context-aware
  // gate; multiplied by ROUTING_EFFECTIVE_CTX here for the baseline
  // peakMemoryMB.
  const kvBytesPerCtxToken =
    2 * resolved.config.num_hidden_layers * resolved.config.num_key_value_heads * resolved.config.head_dim * FP16_BYTES;
  const kvCacheMB = Math.round((kvBytesPerCtxToken * ROUTING_EFFECTIVE_CTX) / 1024 / 1024);
  const activationsMB = Math.round(sizeMB * ACTIVATION_MULT);
  const peakMemoryMB = sizeMB + activationsMB + kvCacheMB + PEAK_RUNTIME_BASE_MB;
  const vramMB = Math.round(sizeMB * 1.1);
  return {
    id: `transformers-js/${resolved.catalogPath}`,
    baseModelId,
    quality,
    qualitySource,
    contextWindow: resolved.config.max_position_embeddings,
    tools: false,
    vision: false,
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: estimateFirstTokenMs(vramMB),
    sizeMB,
    vramMB,
    peakMemoryMB,
    peakMemoryConfidence: 'extrapolated',
    kvBytesPerCtxToken,
    slowOnCpu: true,
  };
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');

  console.log(
    `Iterating ${benchmarkedBaseModelIds.length} benchmarked base models from benchmarks.json — each adapter emits one entry per id it can serve.`,
  );

  // webllm: for each benchmarked base id, look up the smallest-VRAM
  // matching MLC variant. Skip if MLC doesn't ship a quantized
  // variant of this base model.
  const mlcIndex = indexMlcByBaseModel(prebuiltAppConfig.model_list);
  const webllmCandidates: CandidateEntry[] = [];
  for (const baseId of benchmarkedBaseModelIds) {
    const c = await resolveWebllmCandidate(baseId, mlcIndex);
    if (c !== null) webllmCandidates.push(c);
  }
  console.log(
    `\n[webllm] ${webllmCandidates.length} of ${benchmarkedBaseModelIds.length} benchmarked base ids match an MLC variant:`,
  );
  for (const c of webllmCandidates) {
    console.log(
      `  ${c.mlcModelId.padEnd(60)} vram=${c.vramMB.toFixed(0).padStart(5)}MB  quality=${c.quality.toFixed(3)} (${c.qualitySource})`,
    );
  }

  const picks = pickPerTier(webllmCandidates);
  console.log(`\n[webllm] picked ${picks.length} entries (one per VRAM tier):`);
  for (const p of picks) {
    console.log(
      `  ${p.mlcModelId.padEnd(60)} vram=${p.vramMB.toFixed(0).padStart(5)}MB  quality=${p.quality.toFixed(3)}`,
    );
  }

  const catalog = picks.map(toCatalogEntry);
  const json = `${JSON.stringify(catalog, null, 2)}\n`;

  // transformers-js: build a one-shot index of onnx-community's
  // transformers.js-tagged models, then look up each benchmarked base
  // id. The intersection is small (~tens of entries today) but the
  // index avoids HEAD-per-id over a 5000-entry universe.
  console.log('\n[transformers-js] fetching onnx-community index from HF…');
  const onnxIndex = await buildOnnxCommunityIndex();
  console.log(`[transformers-js] index has ${onnxIndex.size} unique base models; intersecting with benchmarks…`);
  const inspected: InspectedCandidate[] = [];
  for (const baseId of benchmarkedBaseModelIds) {
    const canonicalPath = onnxIndex.get(baseId);
    if (canonicalPath === undefined) continue;
    try {
      const resolved = await inspectRepo(canonicalPath);
      const entry = buildTransformersJsEntry(baseId, resolved);
      inspected.push({ entry, baseModelId: baseId });
      console.log(
        `  ${baseId.padEnd(40)} → ${entry.id.padEnd(60)}  vram=${entry.vramMB.toString().padStart(5)}MB  peak=${entry.peakMemoryMB.toString().padStart(5)}MB  ctx=${entry.contextWindow}  quality=${entry.quality.toFixed(3)} (${entry.qualitySource})`,
      );
    } catch (e) {
      console.log(`  SKIP  ${canonicalPath}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const transformersJsPicks = pickTransformersJsPerTier(inspected);
  console.log(`\n[transformers-js] picked ${transformersJsPicks.length} entries (one per VRAM tier):`);
  for (const p of transformersJsPicks) {
    console.log(
      `  ${p.entry.id.padEnd(60)} vram=${p.entry.vramMB.toString().padStart(5)}MB peak=${p.entry.peakMemoryMB.toString().padStart(5)}MB quality=${p.entry.quality.toFixed(3)}`,
    );
  }
  const transformersJsCatalog = transformersJsPicks.map((p) => p.entry);
  const transformersJsJson = `${JSON.stringify(transformersJsCatalog, null, 2)}\n`;

  if (dryRun) {
    console.log('\n--- DRY RUN [webllm] ---');
    console.log(json);
    console.log('\n--- DRY RUN [transformers-js] ---');
    console.log(transformersJsJson);
    return;
  }

  await writeFile(WEBLLM_CATALOG_PATH, json);
  console.log(`\nWrote ${WEBLLM_CATALOG_PATH}`);
  console.log(`  entries: ${catalog.length}`);

  await writeFile(TRANSFORMERS_JS_CATALOG_PATH, transformersJsJson);
  console.log(`Wrote ${TRANSFORMERS_JS_CATALOG_PATH}`);
  console.log(`  entries: ${transformersJsCatalog.length}`);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
