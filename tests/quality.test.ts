import { describe, expect, test } from 'bun:test';
import { qualityFor } from '../src/registry/quality';

describe('qualityFor', () => {
  test('returns score for a benchmarked base model', () => {
    const score = qualityFor('meta-llama/Llama-3.2-1B-Instruct');
    if (score === null) throw new Error('expected score for known model');
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  test('larger model in same family ranks higher', () => {
    const llama1b = qualityFor('meta-llama/Llama-3.2-1B-Instruct');
    const llama8b = qualityFor('meta-llama/Llama-3.1-8B-Instruct');
    if (llama1b === null || llama8b === null) throw new Error('expected scores for both');
    expect(llama8b).toBeGreaterThan(llama1b);
  });

  test('returns null for an unknown base model', () => {
    expect(qualityFor('not-a-real-org/not-a-real-model')).toBeNull();
  });
});
