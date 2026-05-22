import type { LanguageModelV3, LanguageModelV3StreamPart } from '@ai-sdk/provider';
import type { EventEmitter } from './events';
import type { Prepare } from './prepare';
import type { RegistryEntry } from './registry';

/**
 * Wraps a base LanguageModelV3 so the first `doGenerate` / `doStream`
 * call fires `prepare.start(target.id)` — but ONLY at the moment the
 * prep mode dictates. The bug being fixed: prep racing the active call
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
 *     racing the active generate (pre-fix behavior; preserved as
 *     opt-in).
 *
 * Internal module — exported for testing the wiring directly with
 * fake LanguageModelV3 + fake Prepare. Not re-exported from
 * src/index.ts, so the public package API is unchanged.
 */
export function wrapWithPrepTrigger(
  base: LanguageModelV3,
  prepare: Prepare,
  target: RegistryEntry,
  mode: 'sequential' | 'concurrent',
  events?: EventEmitter,
): LanguageModelV3 {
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
      const wrapped = new ReadableStream<LanguageModelV3StreamPart>({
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
