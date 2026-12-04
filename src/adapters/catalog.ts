import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow, type ProviderName } from '../types/branded';

/**
 * Shared shape of a `<provider>-catalog.json` entry. Every cloud
 * adapter parses its committed catalog file against this schema and
 * maps the result into a `RegistryEntry` via `toRegistryEntry`.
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
 * `frontier`, `qualitySource`, `builtIn` apply Valibot defaults during
 * parse — they become required (not optional) on the parsed output.
 */
export interface CatalogJsonEntry {
  id: string;
  quality: number;
  /**
   * Schema applies default 'editorial' at parse time. Stays optional in
   * the TS type to match Valibot's `~standard.types.output` view;
   * `toRegistryEntry` reapplies the default.
   */
  qualitySource?: 'aa' | 'hf-blend' | 'editorial' | 'unknown';
  contextWindow: number;
  tools: boolean;
  vision: boolean;
  costTier: 'free' | 'low' | 'medium' | 'high';
  /** Schema applies default false at parse time; see note on qualitySource. */
  frontier?: boolean;
  typicalFirstTokenMs: number;
  /**
   * Local-engine fields — required for local catalogs (webllm,
   * transformers-js), absent for cloud catalogs.
   */
  sizeMB?: number;
  vramMB?: number;
  peakMemoryMB?: number;
  peakMemoryConfidence?: 'measured' | 'extrapolated';
  kvBytesPerCtxToken?: number;
  slowOnCpu?: boolean;
  /** Schema applies default false at parse time; see note on qualitySource. */
  builtIn?: boolean;
  /**
   * HuggingFace base model id (creator/name) — present on local-engine
   * catalogs; cloud catalogs omit it.
   */
  baseModelId?: string;
  /**
   * Provenance of capability fields. `'provider'` = native /models
   * supplied every value. `'openrouter'` = at least one field fell
   * back to OpenRouter's aggregated listing. Local catalogs don't
   * apply (no aggregator covers them) — schema defaults to 'provider'.
   */
  capabilitySource?: 'provider' | 'openrouter';
  /**
   * The ONNX build transformers.js loads, per device kind. Read by the
   * transformers-js adapter only; it does not go onto `RegistryEntry`. An entry
   * without it sends no dtype, and transformers.js then picks its own default
   * for the device (q8 on wasm, fp32 on webgpu).
   */
  dtype?: { readonly webgpu: TransformersDtype; readonly wasm: TransformersDtype };
}

/**
 * The names transformers.js gives its ONNX builds. `auto` is left out on
 * purpose: this field exists to NAME a build, and `auto` names none.
 */
const TransformersDtypeSchema = v.picklist(['fp32', 'fp16', 'q8', 'int8', 'uint8', 'q4', 'bnb4', 'q4f16']);
export type TransformersDtype = v.InferOutput<typeof TransformersDtypeSchema>;

const CatalogJsonEntrySchemaImpl = v.object({
  id: v.string(),
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  qualitySource: v.exactOptional(v.picklist(['aa', 'hf-blend', 'editorial', 'unknown']), 'editorial'),
  contextWindow: v.number(),
  tools: v.boolean(),
  vision: v.boolean(),
  costTier: v.picklist(['free', 'low', 'medium', 'high']),
  frontier: v.exactOptional(v.boolean(), false),
  typicalFirstTokenMs: v.number(),
  sizeMB: v.exactOptional(v.pipe(v.number(), v.minValue(0))),
  vramMB: v.exactOptional(v.pipe(v.number(), v.minValue(0))),
  peakMemoryMB: v.exactOptional(v.pipe(v.number(), v.minValue(0))),
  peakMemoryConfidence: v.exactOptional(v.picklist(['measured', 'extrapolated'])),
  kvBytesPerCtxToken: v.exactOptional(v.pipe(v.number(), v.minValue(0))),
  slowOnCpu: v.exactOptional(v.boolean()),
  builtIn: v.exactOptional(v.boolean(), false),
  baseModelId: v.exactOptional(v.string()),
  capabilitySource: v.exactOptional(v.picklist(['provider', 'openrouter']), 'provider'),
  dtype: v.exactOptional(v.object({ webgpu: TransformersDtypeSchema, wasm: TransformersDtypeSchema })),
});
// No bidirectional IsEqual here: `v.exactOptional(x, default)` makes
// `~standard.types.output` report the field as optional, while
// `v.InferOutput` reports it as required. The annotation on
// CatalogJsonSchema enforces schema → interface; consumers of this type
// must keep interface ⊆ schema by hand.

export const CatalogJsonSchema: v.GenericSchema<CatalogJsonEntry[]> = v.array(CatalogJsonEntrySchemaImpl);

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
    qualitySource: c.qualitySource ?? 'editorial',
    capabilitySource: c.capabilitySource ?? 'provider',
    capabilities: {
      tools: c.tools,
      vision: c.vision,
      audio: false,
      json: true,
      contextWindow: c.contextWindow,
    },
    costTier: c.costTier,
    frontier: c.frontier ?? false,
    typicalFirstTokenMs: c.typicalFirstTokenMs,
    sizeMB: c.sizeMB ?? null,
    vramMB: c.vramMB ?? null,
    ...(c.peakMemoryMB !== undefined && { peakMemoryMB: c.peakMemoryMB }),
    ...(c.peakMemoryConfidence !== undefined && { peakMemoryConfidence: c.peakMemoryConfidence }),
    ...(c.kvBytesPerCtxToken !== undefined && { kvBytesPerCtxToken: c.kvBytesPerCtxToken }),
    ...(c.slowOnCpu !== undefined && { slowOnCpu: c.slowOnCpu }),
    builtIn: c.builtIn ?? false,
  };
}
