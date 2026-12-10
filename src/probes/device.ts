import * as v from 'valibot';
import {
  getGPU,
  getNavigatorMaxTouchPoints,
  getNavigatorMemoryGB,
  getNavigatorUserAgent,
  getUserAgentBrands,
  type MinimalGPU,
  type MinimalGPUAdapter,
} from '../dom-glue';
import { AnyNumberSchema } from '../schemas';

/**
 * The adapter limits that WebLLM needs, and the one place that states them.
 * They come from `@mlc-ai/web-llm` 0.2.83 (its WebGPU
 * detection code): the engine refuses to start below `maxStorageBuffersPerShaderStage`
 * 10 and `maxComputeWorkgroupStorageSize` 32768. It falls back for
 * `maxStorageBufferBindingSize` down to 128 MB (`1 << 27`) and throws below that.
 * Check them again when that package changes.
 */
export type WebllmGpuLimit =
  | 'maxStorageBuffersPerShaderStage'
  | 'maxComputeWorkgroupStorageSize'
  | 'maxStorageBufferBindingSize';

export const WEBLLM_GPU_REQUIREMENTS: Readonly<Record<WebllmGpuLimit, number>> = {
  maxStorageBuffersPerShaderStage: 10,
  maxComputeWorkgroupStorageSize: 32768,
  maxStorageBufferBindingSize: 1 << 27,
};

const WEBLLM_GPU_LIMITS: readonly WebllmGpuLimit[] = [
  'maxStorageBuffersPerShaderStage',
  'maxComputeWorkgroupStorageSize',
  'maxStorageBufferBindingSize',
];

/**
 * The adapter features that WebLLM needs. Every row of `webllm-catalog.json` is
 * a `q4f16` build, whose shaders compute in 16-bit floats, and WebGPU runs such
 * a shader only on a device made with `shader-f16`. `@mlc-ai/web-llm` 0.2.83
 * asks for that feature only when the adapter has it, and refuses to start a
 * model record that lists it as required, with an error of its own that names
 * the feature. So a device whose adapter lacks it runs no row of the catalog.
 * `tests/webllm-gpu-limits.test.ts` fails when a row that is not an f16 build
 * appears: the rule must then become a rule per row.
 */
export type WebllmGpuFeature = 'shader-f16';

const WEBLLM_GPU_FEATURES: readonly WebllmGpuFeature[] = ['shader-f16'];

/** An adapter limit that is known to be below what WebLLM needs. */
export interface WebllmGpuLimitBlock {
  readonly limit: WebllmGpuLimit;
  readonly required: number;
  readonly actual: number;
}

/** An adapter feature that WebLLM needs and that the adapter is known to lack. */
export interface WebllmGpuFeatureBlock {
  readonly feature: WebllmGpuFeature;
}

/**
 * Why WebLLM cannot start on the adapter: a limit below what it needs, or a
 * feature it needs that the adapter lacks. `'feature' in block` tells them apart.
 */
export type WebllmGpuBlock = WebllmGpuLimitBlock | WebllmGpuFeatureBlock;

/**
 * The engine that runs the page, read from the user agent. Zen and other
 * Firefox forks read as `gecko`. Every browser on iOS reads as `webkit`.
 */
export type BrowserEngine = 'chromium' | 'gecko' | 'webkit';

/**
 * The browser brand, where the router needs it: `'chrome'` for Google Chrome.
 * Chrome, Edge and other Chromium browsers can have the Prompt API, but only
 * Gemini Nano in Google Chrome was measured. So the brand is an allowlist of
 * one, and every other browser has no brand.
 */
export type BrowserBrand = 'chrome';

export interface DeviceCapabilities {
  readonly hasGPU: boolean;
  readonly gpuMaxBuffer: number;
  /**
   * Total system memory in GB, rounded per `navigator.deviceMemory`
   * (Chrome/Edge expose, Safari/Firefox don't). Undefined when the
   * browser doesn't advertise it; eligibility falls back to a
   * conservative default in that case.
   */
  readonly memoryGB?: number;
  /**
   * Per-tab memory budget in MB. Safari aggressively reaps tabs that
   * exceed ~1500MB on Mac / ~500MB on iOS regardless of system RAM;
   * Chromium/Firefox have looser caps closer to system RAM × 0.5.
   * fitsMemoryBudget uses this when set, in place of the system-RAM
   * heuristic. Inferred from UA + memoryGB by probeDevice.
   */
  readonly tabBudgetMB?: number;
  /**
   * Set when the adapter is known to be below a limit that WebLLM needs, or
   * known to lack a feature that it needs. Every WebLLM model is then
   * ineligible. Absent means not blocked or unknown: a limit or a feature that
   * the browser does not state never blocks.
   */
  readonly webllmGpuBlocked?: WebllmGpuBlock;
  /**
   * The browser engine that runs the page. Absent when the user agent does
   * not name one: it is never guessed. A snapshot built by hand without it
   * behaves as if the engine were unknown.
   */
  readonly browserEngine?: BrowserEngine;
  /**
   * `'chrome'` when the probe identifies Google Chrome: from the brand list of
   * `navigator.userAgentData` where the browser has one, else from the user
   * agent (`classifyBrandList`, `classifyBrowserBrand`). Absent for every
   * other browser, and when neither can be read. The router reads it to pick
   * the row of the built-in model (`promptApiRowFor`).
   */
  readonly browserBrand?: BrowserBrand;
}

export const NO_DEVICE: DeviceCapabilities = { hasGPU: false, gpuMaxBuffer: 0 };

export interface ProbeOpts {
  readonly gpu?: MinimalGPU;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3_000;

export async function probeDevice(opts: ProbeOpts = {}): Promise<DeviceCapabilities> {
  const memoryGB = readNavigatorMemory();
  const tabBudgetMB = readTabBudgetMB(memoryGB);
  const browserEngine = readBrowserEngine();
  const browserBrand = readBrowserBrand();
  const memOnly = makeCapabilities({
    hasGPU: false,
    gpuMaxBuffer: 0,
    memoryGB,
    tabBudgetMB,
    browserEngine,
    browserBrand,
  });

  const gpu = opts.gpu ?? readGlobalGPU();
  if (!gpu) return memOnly;

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let adapter: MinimalGPUAdapter | null;
  try {
    adapter = await Promise.race([
      gpu.requestAdapter(),
      new Promise<null>((res) => setTimeout(() => res(null), timeoutMs)),
    ]);
  } catch {
    return memOnly;
  }
  if (!adapter) return memOnly;

  let gpuMaxBuffer = 0;
  try {
    gpuMaxBuffer = adapter.limits.maxBufferSize;
  } catch {
    /* limits getter unimplemented — return hasGPU but no buffer info */
  }
  const webllmGpuBlocked = findWebllmGpuBlock(adapter);
  return makeCapabilities({
    hasGPU: true,
    gpuMaxBuffer,
    memoryGB,
    tabBudgetMB,
    webllmGpuBlocked,
    browserEngine,
    browserBrand,
  });
}

/**
 * The first limit of the adapter that is below what WebLLM needs, else the
 * first feature that WebLLM needs and the adapter lacks, else undefined. A
 * limit that is absent, not a number, or throws on read is unknown and blocks
 * nothing. So is a feature, when `features` is absent, has no `has`, or throws.
 */
function findWebllmGpuBlock(adapter: MinimalGPUAdapter): WebllmGpuBlock | undefined {
  for (const limit of WEBLLM_GPU_LIMITS) {
    const required = WEBLLM_GPU_REQUIREMENTS[limit];
    let actual: unknown;
    try {
      actual = adapter.limits[limit];
    } catch {
      continue;
    }
    if (v.is(AnyNumberSchema, actual) && actual < required) return { limit, required, actual };
  }
  for (const feature of WEBLLM_GPU_FEATURES) {
    if (knownToLack(adapter, feature)) return { feature };
  }
  return undefined;
}

/** The shape of `GPUSupportedFeatures` that the probe reads: a `has` method. */
const SetLikeSchema = v.looseObject({ has: v.function() });

/**
 * True only when the adapter answers `false` for `feature`. Every other answer
 * is unknown: `features` absent, without `has`, or throwing on the read or on
 * the call, and a `has` that returns something other than a boolean.
 */
function knownToLack(adapter: MinimalGPUAdapter, feature: WebllmGpuFeature): boolean {
  let features: unknown;
  try {
    features = adapter.features;
  } catch {
    // A read that throws leaves `features` undefined, and the next line answers `false`.
  }
  if (!v.is(SetLikeSchema, features)) return false;
  try {
    // Called on `features`: a host object throws when `has` runs with no receiver.
    return features.has(feature) === false;
  } catch {
    return false;
  }
}

function makeCapabilities(parts: {
  hasGPU: boolean;
  gpuMaxBuffer: number;
  memoryGB: number | undefined;
  tabBudgetMB: number | undefined;
  webllmGpuBlocked?: WebllmGpuBlock | undefined;
  browserEngine?: BrowserEngine | undefined;
  browserBrand?: BrowserBrand | undefined;
}): DeviceCapabilities {
  return {
    hasGPU: parts.hasGPU,
    gpuMaxBuffer: parts.gpuMaxBuffer,
    ...(parts.memoryGB !== undefined && { memoryGB: parts.memoryGB }),
    ...(parts.tabBudgetMB !== undefined && { tabBudgetMB: parts.tabBudgetMB }),
    ...(parts.webllmGpuBlocked !== undefined && { webllmGpuBlocked: parts.webllmGpuBlocked }),
    ...(parts.browserEngine !== undefined && { browserEngine: parts.browserEngine }),
    ...(parts.browserBrand !== undefined && { browserBrand: parts.browserBrand }),
  };
}

function readBrowserEngine(): BrowserEngine | undefined {
  const ua = getNavigatorUserAgent();
  return ua.isOk() ? classifyBrowserEngine(ua.value) : undefined;
}

/**
 * The engine a user agent names, or undefined when it names none. Every
 * browser on iOS runs WebKit, whatever its name says. Pure for testability.
 */
export function classifyBrowserEngine(userAgent: string): BrowserEngine | undefined {
  const ua = userAgent;
  if (/\b(iPhone|iPad)\b|FxiOS|CriOS|EdgiOS/.test(ua)) return 'webkit';
  if (ua.includes('Firefox/')) return 'gecko';
  if (ua.includes('Chrome/') || ua.includes('Chromium/') || ua.includes('Edg/')) return 'chromium';
  if (isSafari(ua)) return 'webkit';
  return undefined;
}

/**
 * The brand list decides where the browser has one, even when it does not name
 * Google Chrome: Brave and Vivaldi send the user agent of Chrome, and only the
 * list tells them apart. The user agent decides only where there is no list.
 */
function readBrowserBrand(): BrowserBrand | undefined {
  const brands = getUserAgentBrands();
  if (brands.isOk()) return classifyBrandList(brands.value);
  const ua = getNavigatorUserAgent();
  return ua.isOk() ? classifyBrowserBrand(ua.value) : undefined;
}

/**
 * `'chrome'` when the brand list of `navigator.userAgentData` names Google
 * Chrome, written exactly so. Undefined for every other list: Edge, Opera,
 * Brave and Samsung Internet each name themselves, and Vivaldi and a plain
 * Chromium list only `Chromium`. Pure for testability.
 */
export function classifyBrandList(brands: readonly string[]): BrowserBrand | undefined {
  return brands.includes('Google Chrome') ? 'chrome' : undefined;
}

/**
 * The browsers whose user agent carries a `Chrome/` token and a token of their
 * own. Each token stands alone, so `XEdg/` does not count. `Chromium/` is a
 * plain Chromium that names itself.
 */
const NOT_CHROME_TOKENS =
  /\b(?:Edg|EdgA|EdgiOS|OPR|OPT|SamsungBrowser|YaBrowser|UCBrowser|Vivaldi|Brave|Chromium|CriOS)\//;

/**
 * `'chrome'` when a user agent reads as Google Chrome: a `Chrome/` token of its
 * own, and no token of another Chromium browser (`NOT_CHROME_TOKENS`). The
 * fallback where the browser has no brand list. It cannot tell Chrome from
 * a browser that sends the user agent of Chrome unchanged: Brave, Vivaldi and
 * many builds of Chromium do. Pure for testability.
 */
export function classifyBrowserBrand(userAgent: string): BrowserBrand | undefined {
  if (!/\bChrome\//.test(userAgent)) return undefined;
  return NOT_CHROME_TOKENS.test(userAgent) ? undefined : 'chrome';
}

function readTabBudgetMB(memoryGB: number | undefined): number | undefined {
  if (memoryGB === undefined) return undefined;
  const ua = getNavigatorUserAgent();
  if (!ua.isOk()) return undefined;
  const tp = getNavigatorMaxTouchPoints();
  return classifyTabBudgetMB(ua.value, tp.isOk() ? tp.value : 0, memoryGB);
}

/**
 * Best-effort RAM estimate. Browsers that expose navigator.deviceMemory
 * (Chrome, Edge) return it directly. Safari and Firefox don't, so we
 * heuristically classify the device by UA + touch points and pick a
 * conservative-typical default per class.
 *
 * Mobile / iPad → 4GB (covers low-end Android, all current iPads)
 * Desktop      → 8GB (Apple Silicon Macs are 8GB+ since M1; modern
 *                Windows/Linux laptops typically 8-32GB)
 *
 * The point isn't precision — it's avoiding a one-size-fits-all 4GB
 * fallback that excludes legitimate desktop usage of the heavier
 * transformers-js entries on Safari/Firefox.
 */
function readNavigatorMemory(): number | undefined {
  const explicit = getNavigatorMemoryGB();
  if (explicit.isOk()) return explicit.value;
  const ua = getNavigatorUserAgent();
  if (!ua.isOk()) return undefined;
  const tp = getNavigatorMaxTouchPoints();
  return classifyMemoryByUA(ua.value, tp.isOk() ? tp.value : 0);
}

/**
 * Heuristic mapping from UA string + touch points to a likely RAM
 * tier. Pure for testability. Exported because the boundary that
 * matters is "what does local-first-ai assume when navigator.deviceMemory
 * isn't there?" — clearer to test the rule than to mock navigator.
 */
export function classifyMemoryByUA(userAgent: string, maxTouchPoints: number): number {
  if (userAgent.includes('Mobile')) return 4;
  if (userAgent.includes('iPad')) return 4;
  // iPad Safari 13+ reports 'Macintosh' UA; touch distinguishes it.
  if (userAgent.includes('Macintosh') && maxTouchPoints > 1) return 4;
  return 8;
}

const SAFARI_MAC_CAP_MB = 1500;
const SAFARI_IPAD_CAP_MB = 1000;
const SAFARI_IOS_CAP_MB = 500;

/**
 * Per-tab memory budget. Safari's tab reaper triggers around 1500MB
 * on Mac and 500MB on iOS regardless of system RAM, so we cap the
 * budget there even on a 32GB MacBook. Chromium/Firefox have looser
 * per-tab caps closer to systemRAM × 0.5 — for those we just use
 * the memory-based budget directly.
 *
 * Pure for testability.
 */
export function classifyTabBudgetMB(userAgent: string, maxTouchPoints: number, memoryGB: number): number {
  const memoryBased = Math.floor(memoryGB * 1024 * 0.5);
  if (!isSafari(userAgent)) return memoryBased;
  if (userAgent.includes('iPhone')) return Math.min(memoryBased, SAFARI_IOS_CAP_MB);
  if (userAgent.includes('iPad')) return Math.min(memoryBased, SAFARI_IPAD_CAP_MB);
  // iPad Safari 13+ uses 'Macintosh' UA; touch distinguishes from real Mac.
  if (userAgent.includes('Macintosh') && maxTouchPoints > 1) return Math.min(memoryBased, SAFARI_IPAD_CAP_MB);
  return Math.min(memoryBased, SAFARI_MAC_CAP_MB);
}

function isSafari(ua: string): boolean {
  if (!ua.includes('Safari')) return false;
  // Chromium-based browsers spoof Safari in their UA; exclude them.
  if (ua.includes('Chrome')) return false;
  if (ua.includes('CriOS')) return false; // Chrome on iOS
  if (ua.includes('FxiOS')) return false; // Firefox on iOS
  if (ua.includes('EdgiOS')) return false; // Edge on iOS
  if (ua.includes('Edg/')) return false; // Edge on desktop
  return true;
}

function readGlobalGPU(): MinimalGPU | undefined {
  const r = getGPU();
  return r.isOk() ? r.value : undefined;
}
