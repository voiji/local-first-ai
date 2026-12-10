import { describe, expect, it } from 'bun:test';
import {
  addConnectionChangeListener,
  getGPU,
  getNavigatorMemoryGB,
  getPageReportError,
  getSessionStorage,
} from '../src/dom-glue';
import { browserPageScope } from './helpers/reported';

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

describe('getPageReportError', () => {
  it('returns the reportError of a page that has a document and no server runtime, called on the page', () => {
    const page = browserPageScope();
    const r = getPageReportError(page);
    expect(r.isOk()).toBe(true);
    if (r.isOk()) r.value('boom');
    expect(page.reported).toEqual(['boom']);
    expect(page.receivers).toEqual([page]);
  });

  it("is 'unavailable' without a document, and without a reportError function", () => {
    const { document: _document, ...noDocument } = browserPageScope();
    for (const scope of [noDocument, { document: {}, reportError: 'not a function' }]) {
      const r = getPageReportError(scope);
      expect(r.isErr() && r.error).toBe('unavailable');
    }
  });

  it("is 'unavailable' with each sign of a server runtime, read on its own", () => {
    const signs: Record<string, unknown>[] = [
      { Bun: {} },
      { Bun: () => undefined },
      { Deno: {} },
      { process: { versions: { node: '24.0.0' } } },
    ];
    for (const sign of signs) {
      const page = { ...browserPageScope(), ...sign };
      const r = getPageReportError(page);
      expect({ sign, unavailable: r.isErr() && r.error === 'unavailable' }).toEqual({ sign, unavailable: true });
    }
  });

  it('a process shim of a bundler with no versions.node, or a Bun or Deno that is null, is no server runtime', () => {
    for (const shim of [{ process: { versions: {} } }, { process: { env: {} } }, { Bun: null }, { Deno: undefined }]) {
      const r = getPageReportError({ ...browserPageScope(), ...shim });
      expect({ shim, ok: r.isOk() }).toEqual({ shim, ok: true });
    }
  });

  it("on the real globalThis of Bun is 'unavailable'", () => {
    expect(getPageReportError().isErr()).toBe(true);
  });
});
