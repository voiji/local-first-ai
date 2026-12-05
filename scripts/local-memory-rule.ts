/**
 * The memory extrapolation rule of the local catalogs: how `sizeMB`, `vramMB`,
 * `peakMemoryMB` and `kvBytesPerCtxToken` follow from the size of a build and
 * from the model's configuration.
 *
 * This module is the only place the rule is written. It is pure: it fetches
 * nothing and writes nothing. `scripts/verify-local-catalogs.ts` uses it to
 * print the expected fields beside the fields a person wrote in the catalog.
 *
 * The figures are extrapolated from file size. No browser measured them, which
 * is why a catalog row built from this rule says
 * `peakMemoryConfidence: 'extrapolated'`.
 */
import * as v from 'valibot';
import { BASELINE_CTX_TOKENS } from '../src/memory-budget';

const BYTES_PER_MB = 1024 * 1024;

/**
 * Bytes of one fp16 element. The key-value cache is held in fp16 whatever the
 * quantization of the weights.
 */
const FP16_BYTES = 2;

/**
 * Activation overhead as a multiple of the weights. Calibrated on
 * Llama-3.2-1B and Qwen2.5-1.5B at 4096 tokens of context: the runtime holds
 * dequantized weights as scratch space and the intermediate state of each
 * layer. It errs on the high side.
 */
const ACTIVATION_MULT = 1.8;

/** Fixed runtime cost in MB, from the same calibration. */
const PEAK_RUNTIME_BASE_MB = 200;

/** transformers.js: GPU memory as a multiple of the size of the build. */
const TRANSFORMERS_JS_VRAM_PER_SIZE = 1.1;

/**
 * WebLLM: download size as a share of the GPU memory that MLC states for the
 * build (`vram_required_MB`). The rest is runtime overhead.
 */
const WEBLLM_SIZE_PER_VRAM = 0.85;

/** The three numbers of a model's configuration that the rule reads. */
export interface ModelArch {
  /** The layers that keep a key-value cache (see `cachedLayers`). */
  readonly numHiddenLayers: number;
  readonly numKeyValueHeads: number;
  readonly headDim: number;
}

/** The memory fields of a catalog row. The last two need the model's configuration. */
export interface MemoryFields {
  readonly sizeMB: number;
  readonly vramMB: number;
  readonly peakMemoryMB?: number;
  readonly kvBytesPerCtxToken?: number;
}

const HfModelConfigSchema = v.object({
  hidden_size: v.number(),
  num_hidden_layers: v.number(),
  num_attention_heads: v.number(),
  num_key_value_heads: v.optional(v.number()),
  head_dim: v.optional(v.number()),
  layer_types: v.optional(v.array(v.string())),
});

/** A configuration that keeps the text model in a block of its own, as `Qwen/Qwen3.5-2B` does. */
const NestedTextConfigSchema = v.object({ text_config: HfModelConfigSchema });

/**
 * Reads the rule's inputs from a Hugging Face `config.json`. A configuration
 * with no `num_key_value_heads` shares no heads, so the cache uses every
 * attention head. A configuration with no `head_dim` follows the convention
 * `hidden_size / num_attention_heads`. A model with a vision encoder states
 * the text model under `text_config`, and that block is read when the top
 * level states no architecture. Returns `null` for anything that is not such a
 * configuration.
 */
/** The value of `layer_types` for a layer that keeps a key-value cache. */
const FULL_ATTENTION = 'full_attention';

/**
 * How many layers keep a key-value cache. A hybrid model (Qwen3.5) names the
 * kind of each layer in `layer_types`: only a full-attention layer keeps a
 * cache that grows with the context. The other layers hold a state of fixed
 * size. With no `layer_types`, every layer keeps a cache.
 */
function cachedLayers(numHiddenLayers: number, layerTypes: readonly string[] | undefined): number {
  if (layerTypes === undefined) return numHiddenLayers;
  return layerTypes.filter((kind) => kind === FULL_ATTENTION).length;
}

export function archFromHfConfig(raw: unknown): ModelArch | null {
  const top = v.safeParse(HfModelConfigSchema, raw);
  const nested = top.success ? null : v.safeParse(NestedTextConfigSchema, raw);
  const c = top.success ? top.output : nested?.success === true ? nested.output.text_config : null;
  if (c === null) return null;
  return {
    numHiddenLayers: cachedLayers(c.num_hidden_layers, c.layer_types),
    numKeyValueHeads: c.num_key_value_heads ?? c.num_attention_heads,
    headDim: c.head_dim ?? Math.floor(c.hidden_size / c.num_attention_heads),
  };
}

/**
 * Bytes the key-value cache takes per token of context: a key and a value per
 * layer, per shared head, per head dimension, in fp16. It does not depend on
 * the build.
 */
export function kvBytesPerCtxToken(arch: ModelArch): number {
  return 2 * arch.numHiddenLayers * arch.numKeyValueHeads * arch.headDim * FP16_BYTES;
}

/**
 * Peak memory in MB at the baseline context: the weights, the activations,
 * the key-value cache at `BASELINE_CTX_TOKENS` tokens, and the fixed runtime
 * cost.
 */
export function peakMemoryMB(sizeMB: number, kvBytes: number): number {
  const activationsMB = Math.round(sizeMB * ACTIVATION_MULT);
  const kvCacheMB = Math.round((kvBytes * BASELINE_CTX_TOKENS) / BYTES_PER_MB);
  return sizeMB + activationsMB + kvCacheMB + PEAK_RUNTIME_BASE_MB;
}

/**
 * The memory fields of a transformers.js row. `buildBytes` holds the size in
 * bytes of each build the row names (one per device kind). The fields describe
 * the larger build, so that the memory gate holds on both device kinds.
 * Returns `null` when no build size is given.
 */
export function transformersJsMemory(buildBytes: readonly number[], arch: ModelArch): Required<MemoryFields> | null {
  if (buildBytes.length === 0) return null;
  const sizeMB = Math.round(Math.max(...buildBytes) / BYTES_PER_MB);
  const kv = kvBytesPerCtxToken(arch);
  return {
    sizeMB,
    vramMB: Math.round(sizeMB * TRANSFORMERS_JS_VRAM_PER_SIZE),
    peakMemoryMB: peakMemoryMB(sizeMB, kv),
    kvBytesPerCtxToken: kv,
  };
}

/**
 * The memory fields of a WebLLM row, from the GPU memory that MLC states for
 * the build. Without the model's configuration (a gated repository, for
 * example) the rule gives the two size fields only.
 */
export function webllmMemory(vramRequiredMB: number, arch: ModelArch | null): MemoryFields {
  const sizeMB = Math.round(vramRequiredMB * WEBLLM_SIZE_PER_VRAM);
  const vramMB = Math.round(vramRequiredMB);
  if (arch === null) return { sizeMB, vramMB };
  const kv = kvBytesPerCtxToken(arch);
  return { sizeMB, vramMB, peakMemoryMB: peakMemoryMB(sizeMB, kv), kvBytesPerCtxToken: kv };
}

/** The four memory fields, in the order they are printed. */
const MemoryFieldSchema = v.picklist(['sizeMB', 'vramMB', 'peakMemoryMB', 'kvBytesPerCtxToken']);
export type MemoryField = v.InferOutput<typeof MemoryFieldSchema>;
export const MEMORY_FIELDS: readonly MemoryField[] = MemoryFieldSchema.options;

/**
 * Largest relative difference between the catalog and the rule that is not
 * flagged. The rule rounds to whole MB, so an honest hand calculation lands
 * well inside this.
 */
export const MEMORY_TOLERANCE = 0.02;

/**
 * One memory field of one row: what the catalog says, what the rule expects,
 * and the verdict.
 *
 *   'ok'           both sides have a number, and they agree within the tolerance
 *   'differs'      both sides have a number, and they do not agree
 *   'missing'      the rule expects a number and the catalog has none
 *   'not-checked'  the rule has no number (no model configuration was read)
 */
export interface MemoryComparison {
  readonly field: MemoryField;
  readonly catalog: number | undefined;
  readonly expected: number | undefined;
  readonly verdict: 'ok' | 'differs' | 'missing' | 'not-checked';
}

function verdictOf(
  catalog: number | undefined,
  expected: number | undefined,
  tolerance: number,
): MemoryComparison['verdict'] {
  if (expected === undefined) return 'not-checked';
  if (catalog === undefined) return 'missing';
  const scale = Math.max(Math.abs(expected), 1);
  return Math.abs(catalog - expected) / scale > tolerance ? 'differs' : 'ok';
}

/**
 * Compares the memory fields of a catalog row with the fields the rule
 * expects, field by field. A field that neither side has is left out.
 */
export function compareMemory(
  catalog: Partial<MemoryFields>,
  expected: MemoryFields,
  tolerance: number = MEMORY_TOLERANCE,
): readonly MemoryComparison[] {
  const out: MemoryComparison[] = [];
  for (const field of MEMORY_FIELDS) {
    const have = catalog[field];
    const want = expected[field];
    if (have === undefined && want === undefined) continue;
    out.push({ field, catalog: have, expected: want, verdict: verdictOf(have, want, tolerance) });
  }
  return out;
}

/** True when a comparison needs a person: a field differs or is missing. */
export function isFlagged(comparison: MemoryComparison): boolean {
  return comparison.verdict === 'differs' || comparison.verdict === 'missing';
}
