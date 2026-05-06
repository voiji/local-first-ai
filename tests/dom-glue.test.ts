import { describe, expect, it } from 'bun:test';
import { getGPU, getNavigatorMemoryGB } from '../src/dom-glue';

describe('getGPU', () => {
  it("returns Err('unsupported') when navigator is undefined (Bun env)", () => {
    const r = getGPU();
    expect(r.isErr()).toBe(true);
    if (r.isErr()) expect(r.error).toBe('unsupported');
  });
});

describe('getNavigatorMemoryGB', () => {
  it("returns Err('unavailable') when navigator is undefined (Bun env)", () => {
    const r = getNavigatorMemoryGB();
    expect(r.isErr()).toBe(true);
    if (r.isErr()) expect(r.error).toBe('unavailable');
  });
});
