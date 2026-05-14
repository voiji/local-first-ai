import * as v from 'valibot';

export const ProviderApiConfigSchema = v.object({
  apiKey: v.pipe(v.string(), v.minLength(1)),
  baseURL: v.optional(v.pipe(v.string(), v.url())),
});
export type ProviderApiConfig = v.InferOutput<typeof ProviderApiConfigSchema>;

const CloudProviderSchema = v.union([v.pipe(v.string(), v.minLength(1)), ProviderApiConfigSchema]);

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
