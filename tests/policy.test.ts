import { describe, expect, it } from 'bun:test';
import type { RequiredCapabilities } from '../src/pipeline/capability';
import { filterEligible } from '../src/pipeline/policy';
import type { RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';

const NO_CAPS: RequiredCapabilities = { tools: false, json: false, vision: false, longContext: false };

const baseEntry = (id: string, overrides: Partial<RegistryEntry> = {}): RegistryEntry => ({
  id: modelIdOrThrow(id),
  provider: 'anthropic',
  local: false,
  quality: 0.5,
  qualitySource: 'editorial',
  capabilitySource: 'provider',
  capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
  costTier: 'medium',
  frontier: false,
  typicalFirstTokenMs: 700,
  sizeMB: null,
  vramMB: null,
  builtIn: false,
  ...overrides,
});

describe('filterEligible', () => {
  describe('privacy', () => {
    it("drops non-local entries when privacy is 'local'", () => {
      const entries = [
        baseEntry('anthropic/cloud', { local: false }),
        baseEntry('webllm/local', { provider: 'webllm', local: true }),
      ];
      const result = filterEligible(NO_CAPS, { privacy: 'local', costCeiling: 'standard' }, entries);
      expect(result.map((e) => e.id)).toEqual([modelIdOrThrow('webllm/local')]);
    });

    it("keeps cloud entries when privacy is 'any'", () => {
      const entries = [baseEntry('anthropic/cloud')];
      const result = filterEligible(NO_CAPS, { privacy: 'any', costCeiling: 'standard' }, entries);
      expect(result).toHaveLength(1);
    });
  });

  describe('costCeiling', () => {
    it("drops frontier entries when costCeiling is 'standard'", () => {
      const entries = [
        baseEntry('anthropic/standard', { frontier: false }),
        baseEntry('anthropic/frontier', { frontier: true }),
      ];
      const result = filterEligible(NO_CAPS, { privacy: 'any', costCeiling: 'standard' }, entries);
      expect(result.map((e) => e.id)).toEqual([modelIdOrThrow('anthropic/standard')]);
    });

    it("keeps frontier entries when costCeiling is 'high'", () => {
      const entries = [
        baseEntry('anthropic/standard', { frontier: false }),
        baseEntry('anthropic/frontier', { frontier: true }),
      ];
      const result = filterEligible(NO_CAPS, { privacy: 'any', costCeiling: 'high' }, entries);
      expect(result).toHaveLength(2);
    });
  });

  describe('capability bits', () => {
    it('drops entries lacking tools capability when tools required', () => {
      const entries = [
        baseEntry('a/with-tools', { capabilities: { ...baseEntry('x/x').capabilities, tools: true } }),
        baseEntry('a/no-tools', { capabilities: { ...baseEntry('x/x').capabilities, tools: false } }),
      ];
      const result = filterEligible({ ...NO_CAPS, tools: true }, { privacy: 'any', costCeiling: 'high' }, entries);
      expect(result.map((e) => e.id)).toEqual([modelIdOrThrow('a/with-tools')]);
    });

    it('drops entries lacking json capability when json required', () => {
      const entries = [
        baseEntry('a/json', { capabilities: { ...baseEntry('x/x').capabilities, json: true } }),
        baseEntry('a/no-json', { capabilities: { ...baseEntry('x/x').capabilities, json: false } }),
      ];
      const result = filterEligible({ ...NO_CAPS, json: true }, { privacy: 'any', costCeiling: 'high' }, entries);
      expect(result.map((e) => e.id)).toEqual([modelIdOrThrow('a/json')]);
    });

    it('drops entries lacking vision capability when vision required', () => {
      const entries = [
        baseEntry('a/vis', { capabilities: { ...baseEntry('x/x').capabilities, vision: true } }),
        baseEntry('a/no-vis', { capabilities: { ...baseEntry('x/x').capabilities, vision: false } }),
      ];
      const result = filterEligible({ ...NO_CAPS, vision: true }, { privacy: 'any', costCeiling: 'high' }, entries);
      expect(result.map((e) => e.id)).toEqual([modelIdOrThrow('a/vis')]);
    });

    it('drops entries with contextWindow < LONG_CONTEXT_TOKENS when longContext required', () => {
      const entries = [
        baseEntry('a/big', { capabilities: { ...baseEntry('x/x').capabilities, contextWindow: 200_000 } }),
        baseEntry('a/small', { capabilities: { ...baseEntry('x/x').capabilities, contextWindow: 4_096 } }),
      ];
      const result = filterEligible(
        { ...NO_CAPS, longContext: true },
        { privacy: 'any', costCeiling: 'high' },
        entries,
      );
      expect(result.map((e) => e.id)).toEqual([modelIdOrThrow('a/big')]);
    });
  });

  describe('composition', () => {
    it('applies all filters together (privacy + costCeiling + capability)', () => {
      const entries = [
        baseEntry('cloud/frontier-vis', { local: false, frontier: true }),
        baseEntry('cloud/standard-vis', { local: false, frontier: false }),
        baseEntry('cloud/standard-no-vis', {
          local: false,
          frontier: false,
          capabilities: { ...baseEntry('x/x').capabilities, vision: false },
        }),
        baseEntry('webllm/local', { provider: 'webllm', local: true, frontier: false }),
      ];
      const result = filterEligible({ ...NO_CAPS, vision: true }, { privacy: 'any', costCeiling: 'standard' }, entries);
      expect(result.map((e) => e.id).sort()).toEqual(
        [modelIdOrThrow('cloud/standard-vis'), modelIdOrThrow('webllm/local')].sort(),
      );
    });

    it('returns empty array for empty input', () => {
      expect(filterEligible(NO_CAPS, { privacy: 'any', costCeiling: 'high' }, [])).toEqual([]);
    });

    it('returns empty array when every entry is filtered out', () => {
      const entries = [baseEntry('a/frontier', { frontier: true })];
      expect(filterEligible(NO_CAPS, { privacy: 'any', costCeiling: 'standard' }, entries)).toEqual([]);
    });
  });
});
