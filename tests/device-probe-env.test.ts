import { afterEach, describe, expect, it } from 'bun:test';
import { getUserAgentBrands } from '../src/dom-glue';
import {
  classifyBrandList,
  classifyBrowserBrand,
  classifyBrowserEngine,
  classifyMemoryByUA,
  classifyTabBudgetMB,
  probeDevice,
} from '../src/probes/device';

/**
 * `probeDevice()` reads four things off `navigator`: `deviceMemory`,
 * `userAgent`, `maxTouchPoints` and `gpu`. These tests give `navigator` known
 * values for those four fields (as `tests/progressive.test.ts` does for
 * `navigator.connection`) and read the capabilities the probe derives. The
 * derivation is the code under test; the fields are only its input. Every
 * field is put back after each test.
 */

type Field = 'deviceMemory' | 'userAgent' | 'maxTouchPoints' | 'gpu' | 'userAgentData';
const FIELDS: readonly Field[] = ['deviceMemory', 'userAgent', 'maxTouchPoints', 'gpu', 'userAgentData'];

const originals = new Map<Field, PropertyDescriptor | undefined>(
  FIELDS.map((field) => [field, Object.getOwnPropertyDescriptor(globalThis.navigator, field)]),
);

function setNavigator(values: Partial<Record<Field, unknown>>): void {
  for (const field of FIELDS) {
    if (!(field in values)) continue;
    Object.defineProperty(globalThis.navigator, field, { configurable: true, get: () => values[field] });
  }
}

afterEach(() => {
  for (const field of FIELDS) {
    Reflect.deleteProperty(globalThis.navigator, field);
    const original = originals.get(field);
    if (original !== undefined) Object.defineProperty(globalThis.navigator, field, original);
  }
});

const desktopChrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const macSafari =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const iosSafari =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const iosFirefox =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/120.0 Mobile/15E148 Safari/605.1.15';
const iosEdge =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/120.0.2210.126 Mobile/15E148 Safari/605.1.15';
const desktopFirefox = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:120.0) Gecko/20100101 Firefox/120.0';
const linuxWebKit =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

describe('probeDevice reads memory from the browser', () => {
  it('uses navigator.deviceMemory when the browser states it, and half of it as the tab budget', async () => {
    setNavigator({ deviceMemory: 4, userAgent: desktopChrome, maxTouchPoints: 0, gpu: undefined });
    expect(await probeDevice()).toStrictEqual({
      hasGPU: false,
      gpuMaxBuffer: 0,
      memoryGB: 4,
      tabBudgetMB: 2048,
      browserEngine: 'chromium',
      browserBrand: 'chrome',
    });
  });

  it('a stated deviceMemory wins over what the user agent suggests', async () => {
    // A phone user agent alone would be classified as 4 GB.
    setNavigator({ deviceMemory: 8, userAgent: iosFirefox, maxTouchPoints: 5, gpu: undefined });
    expect(await probeDevice()).toStrictEqual({
      hasGPU: false,
      gpuMaxBuffer: 0,
      memoryGB: 8,
      tabBudgetMB: 4096,
      browserEngine: 'webkit',
    });
  });

  it('falls back to the user agent when deviceMemory is absent (Safari, Firefox)', async () => {
    setNavigator({ deviceMemory: undefined, userAgent: iosSafari, maxTouchPoints: 5, gpu: undefined });
    expect(await probeDevice()).toStrictEqual({
      hasGPU: false,
      gpuMaxBuffer: 0,
      memoryGB: 4,
      tabBudgetMB: 500,
      browserEngine: 'webkit',
    });

    setNavigator({ deviceMemory: undefined, userAgent: macSafari, maxTouchPoints: 0, gpu: undefined });
    expect(await probeDevice()).toStrictEqual({
      hasGPU: false,
      gpuMaxBuffer: 0,
      memoryGB: 8,
      tabBudgetMB: 1500,
      browserEngine: 'webkit',
    });
  });

  it('passes maxTouchPoints on: an iPad in desktop mode is a 4 GB device with the iPad tab cap', async () => {
    setNavigator({ deviceMemory: undefined, userAgent: macSafari, maxTouchPoints: 5, gpu: undefined });
    expect(await probeDevice()).toStrictEqual({
      hasGPU: false,
      gpuMaxBuffer: 0,
      memoryGB: 4,
      tabBudgetMB: 1000,
      browserEngine: 'webkit',
    });
  });

  it('reports no memory figure at all when the browser gives neither deviceMemory nor a user agent', async () => {
    setNavigator({ deviceMemory: undefined, userAgent: '', maxTouchPoints: 0, gpu: undefined });
    expect(await probeDevice()).toStrictEqual({ hasGPU: false, gpuMaxBuffer: 0 });
  });

  it('reports memory but no tab budget when the user agent is missing: the Safari cap cannot be ruled out', async () => {
    setNavigator({ deviceMemory: 8, userAgent: '', maxTouchPoints: 0, gpu: undefined });
    expect(await probeDevice()).toStrictEqual({ hasGPU: false, gpuMaxBuffer: 0, memoryGB: 8 });
  });

  it('a device with a GPU carries the same memory figures', async () => {
    setNavigator({ deviceMemory: 16, userAgent: desktopChrome, maxTouchPoints: 0, gpu: undefined });
    const gpu = { requestAdapter: () => Promise.resolve({ limits: { maxBufferSize: 4_294_967_296 } }) };
    expect(await probeDevice({ gpu })).toStrictEqual({
      hasGPU: true,
      gpuMaxBuffer: 4_294_967_296,
      memoryGB: 16,
      tabBudgetMB: 8192,
      browserEngine: 'chromium',
      browserBrand: 'chrome',
    });
  });

  it('with no injected GPU it asks navigator.gpu', async () => {
    setNavigator({
      deviceMemory: 16,
      userAgent: desktopChrome,
      maxTouchPoints: 0,
      gpu: { requestAdapter: () => Promise.resolve({ limits: { maxBufferSize: 1_073_741_824 } }) },
    });
    const result = await probeDevice();
    expect(result.hasGPU).toBe(true);
    expect(result.gpuMaxBuffer).toBe(1_073_741_824);
  });
});

describe('classifyMemoryByUA at its boundaries', () => {
  it('a touch screen alone does not make a desktop a tablet', () => {
    expect(classifyMemoryByUA(linuxWebKit, 10)).toBe(8);
    expect(classifyMemoryByUA(desktopChrome, 10)).toBe(8);
  });

  it('a Mac with one touch point is still a Mac; an iPad in desktop mode reports more than one', () => {
    expect(classifyMemoryByUA(macSafari, 1)).toBe(8);
    expect(classifyMemoryByUA(macSafari, 2)).toBe(4);
  });

  it('an iPad token is enough, with or without a Mobile token', () => {
    expect(classifyMemoryByUA('Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15', 0)).toBe(4);
  });
});

describe('classifyTabBudgetMB at its boundaries', () => {
  it('only Safari is capped: a browser with no Safari token gets the memory-based budget', () => {
    expect(classifyTabBudgetMB(desktopFirefox, 0, 16)).toBe(8192);
  });

  it('Firefox and Edge on iOS carry a Safari token but are not capped as Safari', () => {
    expect(classifyTabBudgetMB(iosFirefox, 5, 4)).toBe(2048);
    expect(classifyTabBudgetMB(iosEdge, 5, 4)).toBe(2048);
    // The same phone in Safari is capped.
    expect(classifyTabBudgetMB(iosSafari, 5, 4)).toBe(500);
  });

  it('the iPad cap needs a Macintosh user agent AND more than one touch point', () => {
    expect(classifyTabBudgetMB(macSafari, 1, 16)).toBe(1500);
    expect(classifyTabBudgetMB(macSafari, 2, 16)).toBe(1000);
    // A touch-screen Linux desktop on a WebKit browser gets the desktop cap.
    expect(classifyTabBudgetMB(linuxWebKit, 10, 16)).toBe(1500);
  });
});

const zen = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:161.0) Gecko/20100101 Firefox/161.0';
const edge =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0';
const iosChrome =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1';

describe('classifyBrowserEngine', () => {
  it('reads gecko from a Firefox user agent and from a Zen user agent', () => {
    expect(classifyBrowserEngine(desktopFirefox)).toBe('gecko');
    expect(classifyBrowserEngine(zen)).toBe('gecko');
  });

  it('reads chromium from Chrome and from Edge', () => {
    expect(classifyBrowserEngine(desktopChrome)).toBe('chromium');
    expect(classifyBrowserEngine(edge)).toBe('chromium');
  });

  it('reads webkit from Safari and from every browser on iOS', () => {
    expect(classifyBrowserEngine(macSafari)).toBe('webkit');
    expect(classifyBrowserEngine(iosSafari)).toBe('webkit');
    expect(classifyBrowserEngine(iosFirefox)).toBe('webkit');
    expect(classifyBrowserEngine(iosEdge)).toBe('webkit');
    expect(classifyBrowserEngine(iosChrome)).toBe('webkit');
  });

  it('reads nothing from an unknown user agent', () => {
    expect(classifyBrowserEngine('curl/8.0')).toBeUndefined();
    expect(classifyBrowserEngine('Mozilla/5.0 (compatible; Something/1.0)')).toBeUndefined();
    expect(classifyBrowserEngine('')).toBeUndefined();
  });
});

const androidEdge =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 EdgA/120.0.0.0';

const opera =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 OPR/106.0.0.0';
const samsung =
  'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36';
const yandex =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 YaBrowser/24.1.0.0 Safari/537.36';
const headless =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36';
const oldChromium =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Ubuntu Chromium/90.0.4430.93 Chrome/90.0.4430.93 Safari/537.36';
const androidChrome =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

/**
 * Only Google Chrome gets the measured number of the built-in model (0.67),
 * so the brand is an allowlist: `'chrome'` when the probe identifies Google
 * Chrome, and nothing in every other case.
 */
describe('classifyBrandList: the brands of `navigator.userAgentData`', () => {
  it('reads chrome when the list names Google Chrome', () => {
    expect(classifyBrandList(['Google Chrome', 'Chromium', 'Not A(Brand'])).toBe('chrome');
    expect(classifyBrandList(['Not_A Brand', 'Chromium', 'Google Chrome'])).toBe('chrome');
  });

  it('reads nothing from Edge, Opera, Brave, Samsung Internet, a plain Chromium or an empty list', () => {
    expect(classifyBrandList(['Microsoft Edge', 'Chromium', 'Not A(Brand'])).toBeUndefined();
    expect(classifyBrandList(['Opera', 'Chromium', 'Not A(Brand'])).toBeUndefined();
    expect(classifyBrandList(['Brave', 'Chromium', 'Not A(Brand'])).toBeUndefined();
    expect(classifyBrandList(['Samsung Internet', 'Chromium', 'Not A(Brand'])).toBeUndefined();
    // Vivaldi lists no brand of its own.
    expect(classifyBrandList(['Chromium', 'Not A(Brand'])).toBeUndefined();
    expect(classifyBrandList([])).toBeUndefined();
  });

  it('a brand that only contains the words is not Google Chrome', () => {
    expect(classifyBrandList(['Google Chrome Beta Fork'])).toBeUndefined();
    expect(classifyBrandList(['google chrome'])).toBeUndefined();
  });
});

describe('getUserAgentBrands reads the brand names', () => {
  it('a list of brands: their names, in order', () => {
    setNavigator({ userAgentData: { brands: [{ brand: 'Chromium', version: '1' }, { brand: 'Google Chrome' }] } });
    expect(getUserAgentBrands().unwrapOr([])).toEqual(['Chromium', 'Google Chrome']);
  });

  it('no list, or a list that is no list of brands: unavailable', () => {
    const reason = () => {
      const brands = getUserAgentBrands();
      return brands.isErr() ? brands.error : null;
    };
    setNavigator({ userAgentData: undefined });
    expect(reason()).toBe('unavailable');
    setNavigator({ userAgentData: { brands: [{ name: 'Google Chrome' }] } });
    expect(reason()).toBe('unavailable');
  });
});

describe('classifyBrowserBrand: the user agent, where the browser has no brand list', () => {
  it('reads chrome from Chrome on the desktop and on Android', () => {
    expect(classifyBrowserBrand(desktopChrome)).toBe('chrome');
    expect(classifyBrowserBrand(androidChrome)).toBe('chrome');
  });

  it('reads nothing from a Chromium browser that names itself', () => {
    expect(classifyBrowserBrand(edge)).toBeUndefined();
    expect(classifyBrowserBrand(androidEdge)).toBeUndefined();
    expect(classifyBrowserBrand(opera)).toBeUndefined();
    expect(classifyBrowserBrand(samsung)).toBeUndefined();
    expect(classifyBrowserBrand(yandex)).toBeUndefined();
    expect(classifyBrowserBrand(oldChromium)).toBeUndefined();
    expect(classifyBrowserBrand(headless)).toBeUndefined();
  });

  it('reads nothing from Firefox, Safari, Chrome on iOS or an unknown user agent', () => {
    expect(classifyBrowserBrand(desktopFirefox)).toBeUndefined();
    expect(classifyBrowserBrand(macSafari)).toBeUndefined();
    expect(classifyBrowserBrand(iosChrome)).toBeUndefined();
    expect(classifyBrowserBrand(iosEdge)).toBeUndefined();
    expect(classifyBrowserBrand('curl/8.0')).toBeUndefined();
    expect(classifyBrowserBrand('')).toBeUndefined();
  });
});

describe('probeDevice carries the browser brand', () => {
  it('a brand list that names Google Chrome gives chrome', async () => {
    setNavigator({
      deviceMemory: 16,
      userAgent: desktopChrome,
      maxTouchPoints: 0,
      gpu: undefined,
      userAgentData: {
        brands: [
          { brand: 'Google Chrome', version: '120' },
          { brand: 'Chromium', version: '120' },
        ],
      },
    });
    expect((await probeDevice()).browserBrand).toBe('chrome');
  });

  it('a brand list without Google Chrome is final: the user agent of Chrome does not make it chrome', async () => {
    // Brave and Vivaldi send the user agent of Chrome.
    setNavigator({
      deviceMemory: 16,
      userAgent: desktopChrome,
      maxTouchPoints: 0,
      gpu: undefined,
      userAgentData: {
        brands: [
          { brand: 'Brave', version: '120' },
          { brand: 'Chromium', version: '120' },
        ],
      },
    });
    expect('browserBrand' in (await probeDevice())).toBe(false);
  });

  it('no brand list: the user agent of Chrome gives chrome', async () => {
    setNavigator({
      deviceMemory: 16,
      userAgent: desktopChrome,
      maxTouchPoints: 0,
      gpu: undefined,
      userAgentData: undefined,
    });
    expect((await probeDevice()).browserBrand).toBe('chrome');
  });

  it('a brand list that is no list of brands: the user agent decides', async () => {
    setNavigator({
      deviceMemory: 16,
      userAgent: edge,
      maxTouchPoints: 0,
      gpu: undefined,
      userAgentData: { brands: 'x' },
    });
    expect('browserBrand' in (await probeDevice())).toBe(false);
    setNavigator({ userAgent: desktopChrome, userAgentData: { brands: [{ name: 'Google Chrome' }] } });
    expect((await probeDevice()).browserBrand).toBe('chrome');
  });

  it('an Edge user agent with no brand list leaves the field absent', async () => {
    setNavigator({ deviceMemory: 16, userAgent: edge, maxTouchPoints: 0, gpu: undefined, userAgentData: undefined });
    expect('browserBrand' in (await probeDevice())).toBe(false);
  });
});

describe('probeDevice carries the browser engine', () => {
  it('a Zen user agent gives gecko', async () => {
    setNavigator({ deviceMemory: undefined, userAgent: zen, maxTouchPoints: 0, gpu: undefined });
    expect((await probeDevice()).browserEngine).toBe('gecko');
  });

  it('an unknown user agent leaves the field absent, not guessed', async () => {
    setNavigator({ deviceMemory: 8, userAgent: 'curl/8.0', maxTouchPoints: 0, gpu: undefined });
    expect('browserEngine' in (await probeDevice())).toBe(false);
  });
});
