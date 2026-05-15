import * as v from 'valibot';
import type { QualityFn } from './quality';

export const ProviderApiConfigSchema = v.object({
  apiKey: v.pipe(v.string(), v.minLength(1)),
  baseURL: v.optional(v.pipe(v.string(), v.url())),
});
export type ProviderApiConfig = v.InferOutput<typeof ProviderApiConfigSchema>;

const CloudProviderSchema = v.union([v.pipe(v.string(), v.minLength(1)), ProviderApiConfigSchema]);

/**
 * Object form of `quality`: a per-model score override map. Keys must
 * be non-empty strings (canonical `provider/model-id`); values must be
 * numbers in [0, 1]. Out-of-range values fail validation at construction.
 */
const QualityScoresSchema = v.record(
  v.pipe(v.string(), v.minLength(1)),
  v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
);

/**
 * Function form of `quality`. Valibot can't structurally validate
 * function arity or return shape, so we accept any function and trust
 * the TypeScript types at the call site. Runtime errors from the
 * function propagate as call failures (see DESIGN.md§Behavior§Ranking).
 */
const QualityFnSchema = v.custom<QualityFn>(
  (input) => typeof input === 'function',
  'quality must be a Record<ModelId, number> or a function (entry, ctx) => number | null',
);

const QualityConfigSchema = v.union([QualityScoresSchema, QualityFnSchema]);

export const ConfigSchema = v.object({
  providers: v.object({
    anthropic: v.optional(CloudProviderSchema),
    openai: v.optional(CloudProviderSchema),
    google: v.optional(CloudProviderSchema),
    openrouter: v.optional(CloudProviderSchema),
    groq: v.optional(CloudProviderSchema),
    cerebras: v.optional(CloudProviderSchema),
    github: v.optional(CloudProviderSchema),
    nvidia: v.optional(CloudProviderSchema),
    sambanova: v.optional(CloudProviderSchema),
    hyperbolic: v.optional(CloudProviderSchema),
    mistral: v.optional(CloudProviderSchema),
    local: v.optional(v.boolean()),
  }),
  privacy: v.optional(v.picklist(['local', 'any'])),
  ambition: v.optional(v.picklist(['default', 'high'])),
  pin: v.optional(v.string()),
  quality: v.optional(QualityConfigSchema),
});
export type Config = v.InferOutput<typeof ConfigSchema>;

/**
 * Best-effort shape of a provider-thrown error. Used by classifyError.
 * Both `status` and `response.status` may be set by different SDKs.
 */
export const ProviderErrorShapeSchema = v.object({
  message: v.optional(v.string()),
  status: v.optional(v.number()),
  response: v.optional(v.object({ status: v.optional(v.number()) })),
});
export type ProviderErrorShape = v.InferOutput<typeof ProviderErrorShapeSchema>;
