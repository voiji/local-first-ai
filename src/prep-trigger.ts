import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { watchLoadProgress } from './adapters/serial-model';
import type { EventEmitter } from './events';
import type { Prepare, PrepareDeps } from './prepare';
import type { RegistryEntry } from './registry';
import type { ModelId } from './types/branded';

/**
 * The default loader of a preparation. It runs one generation on the local
 * model, and the adapter loads the model before that generation. The answer
 * is thrown away, so the generation is capped at one output token: with no
 * cap the model writes a whole answer, which delays `ready` and holds the
 * queue of the engine.
 *
 * Progress: 0 at the start and 1 when the generation has ended. Between the
 * two, the download fractions that the adapter reports for the model
 * (`watchLoadProgress`). A fraction is passed on only when it is above the
 * last one and below 1. So the sequence only rises, and a value that is no
 * fraction (below 0, above 1, not a number) is dropped. A 1 from the provider
 * is dropped too: here 1 means that the model is ready.
 *
 * A limit, seen in Chrome: transformers.js counts a file from the moment the
 * file starts. Its small files are there first, so its fraction is near 1
 * (0.99997) within a second, and falls when the weight file starts. This
 * sequence only rises, so it then stays near 1 until the load ends.
 *
 * `modelFor` builds the model of a target. A throw from it is a rejection of
 * the load.
 *
 * Internal module: `src/index.ts` gives it the models of the adapters, and a
 * test gives it a fake model.
 */
export function warmUpLoader(modelFor: (target: ModelId) => LanguageModelV4): PrepareDeps['loadEngine'] {
  return async (target, signal, onProgress) => {
    const model = modelFor(target);
    onProgress(0);
    let last = 0;
    const stop = watchLoadProgress(model, (fraction) => {
      // Written so that NaN fails the first test.
      if (!(fraction > last) || fraction >= 1) return;
      last = fraction;
      onProgress(fraction);
    });
    try {
      await model.doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: '.' }] }],
        maxOutputTokens: 1,
        abortSignal: signal,
      });
    } finally {
      stop();
    }
    onProgress(1);
  };
}

/**
 * Wraps a base LanguageModelV4 so the first `doGenerate` / `doStream`
 * call fires `prepare.start(target.id)` at the moment the prep mode
 * dictates. The sequential default avoids prep racing the active call
 * for bandwidth + RAM on constrained devices.
 *
 *   `'sequential'` — trigger fires AFTER the active call settles. For
 *     doGenerate, in the finally block (runs on success OR rejection;
 *     a failed first call still wants a prep upgrade). For doStream,
 *     on the wrapped stream's clean close or consumer cancellation —
 *     the real bandwidth/CPU contention is during chunk delivery, not
 *     at doStream's initial Promise resolution.
 *
 *   `'concurrent'` — trigger fires synchronously on the first call,
 *     racing the active generate (preserved as
 *     opt-in).
 *
 * Internal module — exported for testing the wiring directly with
 * fake LanguageModelV4 + fake Prepare. Not re-exported from
 * src/index.ts, so the public package API is unchanged.
 */
export function wrapWithPrepTrigger(
  base: LanguageModelV4,
  prepare: Prepare,
  target: RegistryEntry,
  mode: 'sequential' | 'concurrent',
  events?: EventEmitter,
): LanguageModelV4 {
  let triggered = false;
  let deferredEmitted = false;
  const trigger = (): void => {
    if (triggered) return;
    triggered = true;
    prepare.start(target.id);
  };
  /**
   * In sequential mode, emit `prep-deferred` once on the first call —
   * tells the consumer's UI "prep WILL start after this call settles"
   * so a "downloading…" indicator stays accurate. After this point
   * the consumer knows what to wait for.
   */
  const announceDeferred = (): void => {
    if (deferredEmitted || mode !== 'sequential') return;
    deferredEmitted = true;
    events?.emitPrepDeferred({ target: target.id, reason: 'sequential' });
  };
  return {
    specificationVersion: base.specificationVersion,
    provider: base.provider,
    modelId: base.modelId,
    supportedUrls: base.supportedUrls,
    doGenerate: async (opts) => {
      if (mode === 'concurrent') trigger();
      else announceDeferred();
      try {
        return await base.doGenerate(opts);
      } finally {
        if (mode === 'sequential') trigger();
      }
    },
    doStream: async (opts) => {
      if (mode === 'concurrent') trigger();
      else announceDeferred();
      const result = await base.doStream(opts);
      if (mode !== 'sequential') return result;
      const reader = result.stream.getReader();
      const wrapped = new ReadableStream<LanguageModelV4StreamPart>({
        async pull(controller) {
          const { value, done } = await reader.read();
          if (done) {
            controller.close();
            trigger();
            return;
          }
          controller.enqueue(value);
        },
        cancel(reason) {
          trigger();
          return reader.cancel(reason);
        },
      });
      return { ...result, stream: wrapped };
    },
  };
}
