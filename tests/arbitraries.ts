import * as fc from 'fast-check';
import type { AvailabilitySnapshot } from '../src/availability';
import type { DeviceCapabilities } from '../src/probes/device';
import type { QualitySource, RegistryEntry } from '../src/registry';
import type { Config } from '../src/schemas';
import { type ModelId, modelIdOrThrow, type ProviderName } from '../src/types/branded';

/**
 * fast-check arbitraries for ai-router's core shapes. Shared across the
 * property test suite. Conventions:
 *
 *   - Brand types (ModelId) are minted via the smart constructor so
 *     properties exercise the real branding path.
 *   - Numeric fields stay within their documented ranges (quality [0,1],
 *     contextWindow ≥ 1, etc.) — properties about invalid input belong
 *     in schema tests, not these arbitraries.
 *   - Optional fields are sampled with `option`, so properties see both
 *     populated and absent variants.
 */

const CLOUD_PROVIDERS: readonly ProviderName[] = [
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'groq',
  'cerebras',
  'github',
  'nvidia',
  'sambanova',
  'hyperbolic',
  'mistral',
];

const LOCAL_PROVIDERS: readonly ProviderName[] = ['webllm', 'prompt-api', 'transformers-js'];

const ALL_PROVIDERS: readonly ProviderName[] = [...CLOUD_PROVIDERS, ...LOCAL_PROVIDERS];

export const arbitraryProviderName = (): fc.Arbitrary<ProviderName> => fc.constantFrom(...ALL_PROVIDERS);

export const arbitraryQualitySource = (): fc.Arbitrary<QualitySource> =>
  fc.constantFrom('aa', 'hf-blend', 'editorial', 'unknown');

export const arbitraryCostTier = (): fc.Arbitrary<'free' | 'low' | 'medium' | 'high'> =>
  fc.constantFrom('free', 'low', 'medium', 'high');

/**
 * Mint a ModelId. The suffix is a short alphanumeric string with
 * dashes — matches the catalog's ModelIdRegex. Provider is picked
 * from the known union so the brand always validates.
 */
export const arbitraryModelId = (provider?: ProviderName): fc.Arbitrary<ModelId> =>
  fc
    .tuple(
      provider !== undefined ? fc.constant(provider) : arbitraryProviderName(),
      fc
        .string({ minLength: 1, maxLength: 24, unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-') })
        .filter((s) => s.length > 0 && !s.startsWith('-') && !s.endsWith('-')),
    )
    .map(([p, suffix]) => modelIdOrThrow(`${p}/${suffix}`));

/**
 * Random RegistryEntry. Provider/local/builtIn shape is internally
 * consistent: built-in implies local; cloud entries have null sizeMB/
 * vramMB; local entries have positive sizeMB/vramMB. Quality stays in
 * [0,1]; contextWindow stays positive.
 */
export const arbitraryEntry = (): fc.Arbitrary<RegistryEntry> =>
  arbitraryProviderName().chain((provider) => {
    const isLocal = LOCAL_PROVIDERS.includes(provider);
    const isBuiltIn = provider === 'prompt-api';
    return fc.record({
      id: arbitraryModelId(provider),
      provider: fc.constant(provider),
      local: fc.constant(isLocal),
      quality: fc.double({ min: 0, max: 1, noNaN: true }),
      qualitySource: arbitraryQualitySource(),
      capabilities: fc.record({
        tools: fc.boolean(),
        vision: fc.boolean(),
        audio: fc.constant(false),
        json: fc.boolean(),
        contextWindow: fc.integer({ min: 1024, max: 1_000_000 }),
      }),
      costTier: arbitraryCostTier(),
      frontier: fc.boolean(),
      typicalFirstTokenMs: fc.integer({ min: 50, max: 5000 }),
      sizeMB: isLocal ? fc.integer({ min: 100, max: 8000 }) : fc.constant(null),
      vramMB: isLocal ? fc.integer({ min: 100, max: 8000 }) : fc.constant(null),
      builtIn: fc.constant(isBuiltIn),
    }) as fc.Arbitrary<RegistryEntry>;
  });

export const arbitraryDevice = (): fc.Arbitrary<DeviceCapabilities> =>
  fc.record(
    {
      hasGPU: fc.boolean(),
      gpuMaxBuffer: fc.integer({ min: 0, max: 16_000_000_000 }),
      memoryGB: fc.option(fc.integer({ min: 1, max: 64 }), { nil: undefined }),
      tabBudgetMB: fc.option(fc.integer({ min: 256, max: 8192 }), { nil: undefined }),
    },
    { requiredKeys: ['hasGPU', 'gpuMaxBuffer'] },
  ) as fc.Arbitrary<DeviceCapabilities>;

/**
 * AvailabilitySnapshot with realistic-ish state. cachedModels is empty
 * by default — properties that need cached entries can re-construct.
 */
export const arbitraryAvailability = (): fc.Arbitrary<AvailabilitySnapshot> =>
  fc.record(
    {
      device: arbitraryDevice(),
      cachedModels: fc.constant(new Set<ModelId>()),
      promptApi: fc.boolean(),
      transformersJs: fc.boolean(),
    },
    { requiredKeys: ['device', 'cachedModels'] },
  );

/**
 * AvailabilitySnapshot whose cachedModels matches a subset of an entries
 * pool — for properties that need to exercise the cached-tier branch.
 */
export const arbitraryAvailabilityWithCache = (entries: readonly RegistryEntry[]): fc.Arbitrary<AvailabilitySnapshot> =>
  fc.tuple(arbitraryDevice(), fc.subarray([...entries]), fc.boolean(), fc.boolean()).map(
    ([device, cachedEntries, promptApi, transformersJs]): AvailabilitySnapshot => ({
      device,
      cachedModels: new Set(cachedEntries.map((e) => e.id)),
      promptApi,
      transformersJs,
    }),
  );

/**
 * Polymorphic prep input — strings, objects, and undefined. Targeted at
 * `normalizePrep` totality properties.
 */
export const arbitraryPrepInput = (): fc.Arbitrary<unknown> =>
  fc.oneof(
    fc.constant(undefined),
    fc.constantFrom('sequential', 'concurrent', 'off'),
    fc.record(
      {
        mode: fc.constantFrom('sequential', 'concurrent', 'off'),
        budgetMs: fc.integer({ min: 1, max: 600_000 }),
        respectsConnection: fc.boolean(),
      },
      { requiredKeys: [] },
    ),
  );

/**
 * Build a Config that always passes schema validation. Provider config
 * stays minimal — properties care about ranking/eligibility behavior,
 * not provider-key validation (which has its own tests).
 */
export const arbitraryConfig = (): fc.Arbitrary<Config> =>
  fc.record(
    {
      providers: fc.record(
        {
          anthropic: fc.option(fc.constant('sk-test'), { nil: undefined }),
          openai: fc.option(fc.constant('sk-test'), { nil: undefined }),
          local: fc.option(
            fc.oneof(
              fc.boolean(),
              fc.record(
                {
                  webllm: fc.boolean(),
                  transformersJs: fc.boolean(),
                  promptApi: fc.boolean(),
                },
                { requiredKeys: [] },
              ),
            ),
            { nil: undefined },
          ),
        },
        { requiredKeys: [] },
      ),
      privacy: fc.option(fc.constantFrom('any', 'local'), { nil: undefined }),
      costCeiling: fc.option(fc.constantFrom('standard', 'high'), { nil: undefined }),
      localPreference: fc.option(fc.constantFrom('latency', 'quality'), { nil: undefined }),
    },
    { requiredKeys: ['providers'] },
  ) as fc.Arbitrary<Config>;
