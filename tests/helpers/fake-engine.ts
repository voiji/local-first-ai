import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import {
  type CallQueue,
  createCallQueue,
  type LoadableModel,
  type LoadRules,
  loadFirst,
  reportLoadProgress,
} from '../../src/adapters/serial-model';

const USAGE: LanguageModelV4Usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** One `doStream` call that reached the fake provider. The test writes its stream. */
export interface FakeCall {
  readonly options: LanguageModelV4CallOptions;
  /** One text delta, which is one token. */
  token(text?: string): void;
  part(part: LanguageModelV4StreamPart): void;
  /** A normal finish part, and the end of the stream. */
  finish(): void;
  /** The end of the stream, with no finish part of its own. */
  close(): void;
  fail(reason: unknown): void;
}

/** One `doGenerate` call that reached the fake provider. It never ends until the test ends it. */
export interface FakeGenerate {
  readonly options: LanguageModelV4CallOptions;
  /** End the call with this content. `over` replaces the usage and the finish reason of the result. */
  answer(
    content: LanguageModelV4GenerateResult['content'],
    over?: Partial<Pick<LanguageModelV4GenerateResult, 'usage' | 'finishReason'>>,
  ): void;
  fail(reason: unknown): void;
}

/**
 * A provider model that does only what the test tells it. A load never ends
 * until `finishLoad`, and a stream never ends until `finish` or `fail`: the
 * shape of an engine that stalls.
 */
export interface FakeEngine {
  /** The provider model. */
  readonly inner: LoadableModel;
  /** The model as a local adapter hands it out: `loadFirst` around `inner`. */
  readonly model: LanguageModelV4;
  readonly queue: CallQueue;
  /** Every `doStream` call that reached the provider, in order. */
  readonly calls: FakeCall[];
  /**
   * Every `doGenerate` call that reached the provider, in order. A call with
   * tools gets there, and every `doGenerate` of an engine made with
   * `generateOn: 'provider'`.
   */
  readonly generates: FakeGenerate[];
  /** How many loads started. */
  loads(): number;
  /** How many times the provider model was asked whether it has loaded. */
  availabilityAsks(): number;
  /** Report a download fraction of the running load, as the adapter passes it on. */
  progress(fraction: number): void;
  finishLoad(): void;
}

export const NO_RULES: LoadRules = { refuse: () => {}, claim: () => {}, loaded: () => {}, loadFailed: () => {} };

export function createFakeEngine(
  opts: {
    loaded?: boolean;
    queue?: CallQueue;
    rules?: LoadRules;
    id?: string;
    /** Where `doGenerate` of the router runs. Default `'stream'`. WebLLM is `'provider'`. */
    generateOn?: 'stream' | 'provider';
    /** Runs each time the provider model is asked whether it has loaded, before it answers. */
    whenAsked?: () => void;
  } = {},
): FakeEngine {
  let loaded = opts.loaded ?? true;
  let loads = 0;
  let asks = 0;
  let endLoad: () => void = () => {};
  let onProgress: ((fraction: number) => void) | undefined;
  const calls: FakeCall[] = [];
  const generates: FakeGenerate[] = [];
  const queue = opts.queue ?? createCallQueue();

  const inner: LoadableModel = {
    specificationVersion: 'v4',
    provider: 'fake-engine',
    modelId: opts.id ?? 'fake',
    supportedUrls: {},
    availability: async () => {
      asks++;
      opts.whenAsked?.();
      return loaded ? 'available' : 'downloadable';
    },
    createSessionWithProgress: (listener) => {
      loads++;
      onProgress = listener;
      return new Promise<object>((resolve) => {
        endLoad = () => {
          loaded = true;
          resolve({});
        };
      });
    },
    doGenerate: (options) => {
      if ((options.tools?.length ?? 0) === 0 && opts.generateOn !== 'provider') {
        return Promise.reject(new Error('fake engine: the router must call doStream'));
      }
      return new Promise<LanguageModelV4GenerateResult>((resolve, reject) => {
        generates.push({
          options,
          answer: (content, over) =>
            resolve({ content, finishReason: { unified: 'stop', raw: 'stop' }, usage: USAGE, warnings: [], ...over }),
          fail: reject,
        });
      });
    },
    doStream: async (options) => {
      let controller: ReadableStreamDefaultController<LanguageModelV4StreamPart> | undefined;
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(c) {
          controller = c;
        },
      });
      calls.push({
        options,
        token: (text = 'x') => controller?.enqueue({ type: 'text-delta', id: 't', delta: text }),
        part: (part) => controller?.enqueue(part),
        finish: () => {
          controller?.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: USAGE });
          controller?.close();
        },
        close: () => controller?.close(),
        fail: (reason) => controller?.error(reason),
      });
      return { stream };
    },
  };

  // The progress callback of the two local adapters, word for word.
  const model: LanguageModelV4 = loadFirst(
    inner,
    inner,
    queue,
    opts.rules ?? NO_RULES,
    (fraction) => reportLoadProgress(model, fraction),
    { generateOn: opts.generateOn ?? 'stream' },
  );

  return {
    inner,
    model,
    queue,
    calls,
    generates,
    loads: () => loads,
    availabilityAsks: () => asks,
    progress: (fraction) => onProgress?.(fraction),
    finishLoad: () => endLoad(),
  };
}
