import { describe, expect, it } from 'bun:test';
import { addConnectionChangeListener, getGPU, getNavigatorMemoryGB, getSessionStorage } from '../src/dom-glue';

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

describe('addConnectionChangeListener', () => {
  it("returns Err('unavailable') when navigator.connection is absent", () => {
    const r = addConnectionChangeListener(() => {});
    expect(r.isErr()).toBe(true);
    if (r.isErr()) expect(r.error).toBe('unavailable');
  });

  it('attaches via addEventListener and fires handler on dispatched change', () => {
    const target = new EventTarget();
    const conn = Object.assign(target, { saveData: false });
    Object.defineProperty(globalThis.navigator, 'connection', {
      configurable: true,
      get: () => conn,
    });
    try {
      let fired = 0;
      const r = addConnectionChangeListener(() => {
        fired++;
      });
      expect(r.isOk()).toBe(true);
      target.dispatchEvent(new Event('change'));
      expect(fired).toBe(1);
      if (r.isOk()) r.value();
      target.dispatchEvent(new Event('change'));
      expect(fired).toBe(1);
    } finally {
      Object.defineProperty(globalThis.navigator, 'connection', {
        configurable: true,
        get: () => undefined,
      });
    }
  });
});
