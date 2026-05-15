#!/usr/bin/env bun
/**
 * Auto-curate src/adapters/webllm-catalog.json from MLC's published
 * model catalog.
 *
 * Phase F.1 of the "kill editorial" effort. Cloud catalogs already
 * derive from provider listings + AA + HF. Local catalogs were the
 * last bastion of hand-picked TS arrays in webllm.ts / transformers-js.ts.
 * This script replaces the webllm picks with auto-discovery driven by
 * MLC's `prebuiltAppConfig` export.
 *
 * Pipeline per local provider:
 *   1. Pull candidate model records from the upstream catalog.
 *   2. Filter: q4f16_1 quantization, instruction-tuned, non-vision.
 *   3. Map each MLC model_id → HF base model id via the family-prefix
 *      → creator-slug convention (NAMING_MAP). Drop entries with no
 *      mapped creator (we can't look them up against benchmarks).
 *   4. Resolve quality via qualityFor(baseModelId). Drop entries with
 *      no benchmark coverage — keeps the catalog deterministic.
 *   5. Group by VRAM tier; pick highest-quality per tier.
 *   6. Emit catalog JSON in the same shape as cloud catalogs (vis-a-vis
 *      CatalogJsonSchema in src/adapters/catalog.ts), plus the local-
 *      specific fields (sizeMB, vramMB, peakMemoryMB, slowOnCpu).
 *
 * transformers-js auto-curation is Phase F.2 (deferred — the HF ONNX
 * community org listing is less structured than MLC's prebuiltAppConfig,
 * and we'd need to derive vramMB / peakMemoryMB heuristically from
 * model file size + ONNX runtime memory model).
 *
 * Usage:
 *   bun run scripts/refresh-local-catalogs.ts           # writes JSON
 *   bun run scripts/refresh-local-catalogs.ts --dry-run # prints, doesn't write
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ModelRecord } from '@mlc-ai/web-llm';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import { qualityInfoFor } from '../src/registry/quality';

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
 * Bands picked to match the spread MLC publishes — at time of writing
 * there are clusters around ~800 MB (small mobile), ~1.6 GB (small),
 * ~2.2 GB (mid), ~4.5 GB (large), ~5+ GB (very large). Finer bands at
 * the small end give mobile-class devices a real choice; coarser
 * bands at the large end avoid near-duplicates.
 */
const VRAM_TIERS: ReadonlyArray<{ name: string; maxMB: number }> = [
  { name: 'sub-1.2GB', maxMB: 1200 },
  { name: '1.2-2GB', maxMB: 2000 },
  { name: '2-3.5GB', maxMB: 3500 },
  { name: '3.5-8GB', maxMB: 8000 },
];

/**
 * Dedupe candidates by HF base model id — keeping the smaller-VRAM
 * variant when MLC ships multiple (typical: `-MLC` 4k-context and
 * `-MLC-1k` short-context of the same base model, both ~same quality
 * but different memory profiles). Smaller-VRAM is more portable;
 * larger-VRAM consumers can still reach it via pin.
 */
function dedupeByBase(candidates: readonly CandidateEntry[]): CandidateEntry[] {
  const byBase = new Map<string, CandidateEntry>();
  for (const c of candidates) {
    const prev = byBase.get(c.baseModelId);
    if (prev === undefined || c.vramMB < prev.vramMB) byBase.set(c.baseModelId, c);
  }
  return [...byBase.values()];
}

interface CandidateEntry {
  readonly mlcModelId: string;
  readonly baseModelId: string;
  readonly quality: number;
  readonly qualitySource: 'aa' | 'hf-blend' | 'editorial' | 'unknown';
  readonly vramMB: number;
  readonly contextWindow: number;
  readonly lowResourceRequired: boolean;
}

function collectCandidates(records: readonly ModelRecord[]): CandidateEntry[] {
  const out: CandidateEntry[] = [];
  for (const r of records) {
    // q4f16_1 only (consistent quantization quality vs base).
    if (!r.model_id.includes('q4f16_1')) continue;
    // Instruction-tuned only — the catalog routes chat/instruct calls.
    if (!/(-Instruct-|-instruct-|-it-)/.test(r.model_id)) continue;
    // Drop vision variants — current routing doesn't differentiate
    // vision-capable local models. Add when capability inference + tier
    // ordering wire vision.
    if (/-vision-/i.test(r.model_id) || /-vl-/i.test(r.model_id)) continue;
    // Math / coder specialisations are pulled from the same base
    // models; AA / HF score them under the base. Skip to avoid duplicate
    // catalog entries pointing at the same baseModelId.
    if (/-Math-/i.test(r.model_id) || /-Coder-/i.test(r.model_id)) continue;
    // Must have a vram figure to tier by.
    if (typeof r.vram_required_MB !== 'number') continue;

    const baseModelId = deriveBaseModelId(r.model_id);
    if (baseModelId === null) continue;

    const info = qualityInfoFor(baseModelId);
    if (info === null) continue; // no benchmark coverage → drop

    out.push({
      mlcModelId: r.model_id,
      baseModelId,
      quality: info.quality,
      qualitySource: info.qualitySource,
      vramMB: r.vram_required_MB,
      contextWindow: r.overrides?.context_window_size ?? 4096,
      lowResourceRequired: r.low_resource_required === true,
    });
  }
  return out;
}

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
 * loss; we use 10% as a conservative routing penalty so smart-llm prefers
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
  return {
    id: `webllm/${c.mlcModelId}`,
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
    sizeMB: Math.round(c.vramMB * 0.85),
    vramMB: Math.round(c.vramMB),
  };
}

/**
 * Transformers-js operational seed list. Each entry pins one HF-hosted
 * ONNX variant of an instruction-tuned model. The HF ONNX community
 * org doesn't publish a structured catalog like MLC, so the seed list
 * is hand-typed for now — full auto-discovery from HF org listings is
 * Phase F.2 (deferred). Quality + qualitySource get derived per refresh
 * via baseModelId lookup; operational metadata (sizeMB/vramMB/peakMemoryMB)
 * is hosting fact about ONNX runtime memory profiles.
 */
interface TransformersJsSeed {
  readonly catalogId: string;
  readonly baseModelId: string;
  readonly contextWindow: number;
  readonly sizeMB: number;
  readonly vramMB: number;
  readonly peakMemoryMB?: number;
}

const TRANSFORMERS_JS_SEEDS: ReadonlyArray<TransformersJsSeed> = [
  {
    catalogId: 'transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct',
    baseModelId: 'HuggingFaceTB/SmolLM2-360M-Instruct',
    contextWindow: 8_192,
    sizeMB: 730,
    vramMB: 800,
  },
  {
    catalogId: 'transformers-js/onnx-community/Qwen3-0.6B-ONNX',
    baseModelId: 'Qwen/Qwen3-0.6B',
    contextWindow: 32_768,
    sizeMB: 600,
    vramMB: 700,
    peakMemoryMB: 1300,
  },
  {
    catalogId: 'transformers-js/onnx-community/Llama-3.2-1B-Instruct',
    baseModelId: 'meta-llama/Llama-3.2-1B-Instruct',
    contextWindow: 131_072,
    sizeMB: 1200,
    vramMB: 1300,
    peakMemoryMB: 3000,
  },
  {
    catalogId: 'transformers-js/onnx-community/Qwen2.5-1.5B-Instruct',
    baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
    contextWindow: 32_768,
    sizeMB: 1500,
    vramMB: 1600,
    peakMemoryMB: 3500,
  },
];

/**
 * ONNX int8 quantization penalty vs un-quantized base — typically
 * 5% accuracy loss. Lighter than webllm's q4f16_1 (10%).
 */
const ONNX_INT8_PENALTY = 0.05;

interface TransformersJsCatalogEntry {
  readonly id: string;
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
  readonly peakMemoryMB?: number;
  readonly slowOnCpu: true;
}

function buildTransformersJsEntry(seed: TransformersJsSeed): TransformersJsCatalogEntry {
  const info = qualityInfoFor(seed.baseModelId);
  // Same 'unknown' fallback as webllm: if no benchmark covers, land
  // in catalog with quality 0 — reachable, never preferred unless
  // overridden via Config.quality.
  const quality = info === null ? 0 : Number((info.quality * (1 - ONNX_INT8_PENALTY)).toFixed(3));
  const qualitySource = info === null ? 'unknown' : info.qualitySource;
  const entry: TransformersJsCatalogEntry = {
    id: seed.catalogId,
    quality,
    qualitySource,
    contextWindow: seed.contextWindow,
    tools: false,
    vision: false,
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: estimateFirstTokenMs(seed.vramMB),
    sizeMB: seed.sizeMB,
    vramMB: seed.vramMB,
    slowOnCpu: true,
    ...(seed.peakMemoryMB !== undefined && { peakMemoryMB: seed.peakMemoryMB }),
  };
  return entry;
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');

  const rawCandidates = collectCandidates(prebuiltAppConfig.model_list);
  const candidates = dedupeByBase(rawCandidates);
  console.log(`[webllm] discovered ${rawCandidates.length} MLC candidates; ${candidates.length} unique base models:`);
  for (const c of candidates) {
    console.log(
      `  ${c.mlcModelId.padEnd(60)} vram=${c.vramMB.toFixed(0).padStart(5)}MB  quality=${c.quality.toFixed(3)} (${c.qualitySource})`,
    );
  }

  const picks = pickPerTier(candidates);
  console.log(`\n[webllm] picked ${picks.length} entries (one per VRAM tier):`);
  for (const p of picks) {
    console.log(
      `  ${p.mlcModelId.padEnd(60)} vram=${p.vramMB.toFixed(0).padStart(5)}MB  quality=${p.quality.toFixed(3)}`,
    );
  }

  const catalog = picks.map(toCatalogEntry);
  const json = `${JSON.stringify(catalog, null, 2)}\n`;

  const transformersJsCatalog = TRANSFORMERS_JS_SEEDS.map(buildTransformersJsEntry);
  console.log(`\n[transformers-js] built ${transformersJsCatalog.length} entries from operational seed list:`);
  for (const e of transformersJsCatalog) {
    console.log(
      `  ${e.id.padEnd(60)} vram=${e.vramMB.toString().padStart(5)}MB  quality=${e.quality.toFixed(3)} (${e.qualitySource})`,
    );
  }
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
