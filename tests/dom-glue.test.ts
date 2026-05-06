import { describe, expect, it } from 'bun:test';
import { getGPU, getNavigatorMemoryGB, getSessionStorage } from '../src/dom-glue';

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

describe('getSessionStorage', () => {
  it("returns Err('unavailable') when globalThis.sessionStorage is absent (Bun env)", () => {
    const r = getSessionStorage();
    expect(r.isErr()).toBe(true);
    if (r.isErr()) expect(r.error).toBe('unavailable');
  });
});
