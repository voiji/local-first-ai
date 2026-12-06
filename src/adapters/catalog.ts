import * as v from 'valibot';
import type { QualitySource, RegistryEntry } from '../registry';
import { modelIdOrThrow, type ProviderName } from '../types/branded';

/**
 * Shared shape of a `<provider>-catalog.json` entry. Every cloud
 * adapter parses its committed catalog file against this schema and
 * maps the result into a `RegistryEntry` via `toRegistryEntry`.
 *
 * Field provenance:
 *
 *   Read from the provider's model listing where it has them:
 *     - contextWindow, tools, vision, costTier
 *   Written by hand (no provider publishes these):
 *     - quality, qualitySource, qualityRef, frontier, typicalFirstTokenMs
 *   Constant for all cloud:
 *     - local=false, audio=false, json=true, sizeMB/vramMB=null,
 *       builtIn=false
 *
 * `frontier`, `builtIn` and `capabilitySource` apply Valibot defaults during
 * parse. `qualitySource` has no default: every row states it.
 */
export interface CatalogJsonEntry {
  id: string;
  quality: number;
  /** Where `quality` comes from. Required: a row with no source is refused. */
  qualitySource: QualitySource;
  /**
   * The evidence behind `quality`, in a few words. A `published` or an
   * `estimated` row carries one. A `tier` row needs none.
   */
  qualityRef?: string;
  /**
   * The row's step on the ladder: a size step for a local row, a price step
   * for a cloud row. Catalog only. It does not go onto `RegistryEntry`.
   */
  step?: CatalogStep;
  /** The model family, for example `Qwen2.5`. Catalog only, like `step`. */
  family?: string;
  contextWindow: number;
  tools: boolean;
  vision: boolean;
  costTier: 'free' | 'low' | 'medium' | 'high';
  /**
   * Schema applies default false at parse time. Stays optional in the TS
   * type to match Valibot's `~standard.types.output` view; `toRegistryEntry`
   * reapplies the default.
   */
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
  /** Schema applies default false at parse time; see note on frontier. */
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
  /**
   * How fast the row ran, in tokens per second, per browser engine and per
   * device. Only cells that a person measured are present. The transformers-js
   * adapter reads it to choose the device (see `pickTransformersDevice`). It
   * does not go onto `RegistryEntry`. The only place these numbers are written
   * is the catalog JSON.
   */
  measuredTokensPerSecond?: MeasuredTokensPerSecond;
}

/**
 * The names transformers.js gives its ONNX builds. `auto` is left out on
 * purpose: this field exists to NAME a build, and `auto` names none.
 */
const TransformersDtypeSchema = v.picklist(['fp32', 'fp16', 'q8', 'int8', 'uint8', 'q4', 'bnb4', 'q4f16']);
export type TransformersDtype = v.InferOutput<typeof TransformersDtypeSchema>;

const SpeedSchema = v.pipe(v.number(), v.gtValue(0));
const DeviceSpeedsSchema = v.strictObject({ webgpu: v.exactOptional(SpeedSchema), wasm: v.exactOptional(SpeedSchema) });
const MeasuredTokensPerSecondSchema = v.strictObject({
  chromium: v.exactOptional(DeviceSpeedsSchema),
  gecko: v.exactOptional(DeviceSpeedsSchema),
});
/** Tokens per second on each device, where a person measured it. */
export type DeviceSpeeds = v.InferOutput<typeof DeviceSpeedsSchema>;
/** The measured speeds of one row, by browser engine. WebKit has no key: nobody measured it. */
export type MeasuredTokensPerSecond = v.InferOutput<typeof MeasuredTokensPerSecondSchema>;

/**
 * The steps a catalog row can sit on. A local row uses a size step, a cloud
 * row a price step.
 */
const CatalogStepSchema = v.picklist(['0.4B', '1B', '2B', '4B', '8B', 'best', 'standard', 'cheap']);
export type CatalogStep = v.InferOutput<typeof CatalogStepSchema>;

const CatalogJsonEntrySchemaImpl = v.object({
  id: v.string(),
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  qualitySource: v.picklist(['published', 'estimated', 'tier']),
  qualityRef: v.exactOptional(v.string()),
  step: v.exactOptional(CatalogStepSchema),
  family: v.exactOptional(v.string()),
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
  measuredTokensPerSecond: v.exactOptional(MeasuredTokensPerSecondSchema),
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
    qualitySource: c.qualitySource,
    ...(c.qualityRef !== undefined && { qualityRef: c.qualityRef }),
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
