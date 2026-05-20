import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow, type ProviderName } from '../types/branded';

/**
 * Shared shape of a `<provider>-catalog.json` entry. Every cloud
 * adapter parses its committed catalog file against this schema and
 * maps the result into a `RegistryEntry` via `toRegistryEntry`.
 *
 * The 11 cloud adapters previously each declared the same schema +
 * `toEntry` function differing only by `provider` string. Extracting
 * here keeps every catalog file conformant to the same shape and
 * means schema evolution touches one file, not eleven.
 *
 * Field provenance:
 *
 *   Deterministic / provider-listing-derived where available:
 *     - contextWindow, tools, vision, costTier
 *   Editorial (provider never publishes these):
 *     - quality, frontier, typicalFirstTokenMs
 *   Constant for all cloud:
 *     - local=false, audio=false, json=true, sizeMB/vramMB=null,
 *       builtIn=false
 *
 * `frontier` defaults to false via Valibot's optional default —
 * catalog.json files written before frontier was a field still parse
 * cleanly; new generator output writes it explicit.
 */
export const CatalogJsonSchema = v.array(
  v.object({
    id: v.string(),
    quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
    /**
     * Provenance of `quality`. Optional in the JSON so existing catalog
     * files parse without modification; defaults to `'editorial'`. The
     * Phase D AA refresh writes this field explicit when AA data lands
     * for an entry.
     */
    qualitySource: v.optional(v.picklist(['aa', 'hf-blend', 'editorial', 'unknown']), 'editorial'),
    contextWindow: v.number(),
    tools: v.boolean(),
    vision: v.boolean(),
    costTier: v.picklist(['free', 'low', 'medium', 'high']),
    frontier: v.optional(v.boolean(), false),
    typicalFirstTokenMs: v.number(),
    /**
     * Local-engine fields — required for local catalogs (webllm,
     * transformers-js), absent for cloud catalogs. Validated as
     * optional here so the same schema serves both shapes; the
     * adapter's `kind` carries the discriminator and toRegistryEntry
     * propagates null for cloud.
     */
    sizeMB: v.optional(v.pipe(v.number(), v.minValue(0))),
    vramMB: v.optional(v.pipe(v.number(), v.minValue(0))),
    peakMemoryMB: v.optional(v.pipe(v.number(), v.minValue(0))),
    /**
     * Provenance of `peakMemoryMB`. `'extrapolated'` — computed from
     * an architecture formula (GQA-aware KV cache + activation
     * multiplier). `'measured'` — taken from a real device run.
     * Auto-curated local catalogs emit `'extrapolated'`; consumers
     * with real measurements can override. Absent on cloud entries.
     */
    peakMemoryConfidence: v.optional(v.picklist(['measured', 'extrapolated'])),
    /**
     * KV-cache bytes per token of context. Set on entries derived
     * from an architecture-readable runtime (transformers-js: from
     * config.json's num_layers × num_kv_heads × head_dim × fp16).
     * Used by the context-aware memory gate to scale peakMemoryMB
     * for requests larger than the routing-time baseline (4096
     * tokens). Absent on entries where the runtime doesn't expose
     * arch fields (webllm reads MLC's prebuiltAppConfig which lacks
     * them); the gate falls back to baseline peakMemoryMB in that
     * case.
     */
    kvBytesPerCtxToken: v.optional(v.pipe(v.number(), v.minValue(0))),
    slowOnCpu: v.optional(v.boolean()),
    builtIn: v.optional(v.boolean(), false),
    /**
     * HuggingFace base model id (creator/name) — present on local-engine
     * catalogs where the catalog id is the runtime artifact (ONNX
     * mirror, MLC quantization) and the base model id is needed
     * separately for benchmark lookup. Cloud catalogs omit it.
     */
    baseModelId: v.optional(v.string()),
  }),
);

export type CatalogJsonEntry = v.InferOutput<typeof CatalogJsonSchema>[number];

/**
 * Map a catalog-json entry to the `RegistryEntry` shape the router
 * consumes. The only per-adapter variation is `provider` — passed in
 * by the caller, narrowed to the `ProviderName` brand union. The
 * `local` flag mirrors whether sizeMB/vramMB are populated (a cheap
 * structural signal; cloud entries always lack both).
 */
export function toRegistryEntry(c: CatalogJsonEntry, provider: ProviderName): RegistryEntry {
  const local = c.sizeMB !== undefined || c.vramMB !== undefined;
  return {
    id: modelIdOrThrow(c.id),
    provider,
    local,
    quality: c.quality,
    qualitySource: c.qualitySource,
    capabilities: {
      tools: c.tools,
      vision: c.vision,
      audio: false,
      json: true,
      contextWindow: c.contextWindow,
    },
    costTier: c.costTier,
    frontier: c.frontier,
    typicalFirstTokenMs: c.typicalFirstTokenMs,
    sizeMB: c.sizeMB ?? null,
    vramMB: c.vramMB ?? null,
    ...(c.peakMemoryMB !== undefined && { peakMemoryMB: c.peakMemoryMB }),
    ...(c.peakMemoryConfidence !== undefined && { peakMemoryConfidence: c.peakMemoryConfidence }),
    ...(c.kvBytesPerCtxToken !== undefined && { kvBytesPerCtxToken: c.kvBytesPerCtxToken }),
    ...(c.slowOnCpu !== undefined && { slowOnCpu: c.slowOnCpu }),
    builtIn: c.builtIn,
  };
}
