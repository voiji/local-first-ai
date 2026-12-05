/**
 * Thinking text of the WebLLM models that think by default.
 *
 * Seen in Chrome 158 with `Qwen3.5-2B-q4f16_1-MLC` (numbers in
 * `docs/lanes/ladder.md`). With no option the model writes its thoughts into
 * the answer as text, inside `<think>` tags, and a short answer budget ends
 * inside the thoughts. With `enable_thinking: false` MLC writes an EMPTY block
 * into the reply header itself, and the answer then begins with that block.
 *
 * So the adapter does two things for these models, and only for them:
 *   1. It asks MLC for no thinking, unless the caller gave an `extra_body` for
 *      `web-llm` in `providerOptions`. A caller who gives one decides alone.
 *   2. It removes the one empty block from the start of the answer.
 *
 * A block that holds thoughts is never removed: the caller asked for them.
 * MLC writes the empty block for ANY model when asked, so the option must not
 * reach a model that does not think.
 */
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import * as v from 'valibot';
import { withCalls } from './serial-model';

/** The key of `providerOptions` that `@browser-ai/web-llm` reads. */
const PROVIDER_KEY = 'web-llm';

/** What MLC writes into the reply header for `enable_thinking: false`. */
export const EMPTY_THINK_BLOCK = '<think>\n\n</think>\n\n';

const HasExtraBody = v.looseObject({ extra_body: v.unknown() });

/** Whether the MLC build `suffix` thinks unless told not to. */
export function thinksByDefault(suffix: string): boolean {
  return suffix.startsWith('Qwen3.5-') || suffix.startsWith('Qwen3-');
}

/**
 * `options` with thinking turned off. `null` when the caller gave an
 * `extra_body` for this provider: the call then goes out as the caller wrote it.
 */
export function thinkingOffOptions(options: LanguageModelV4CallOptions): LanguageModelV4CallOptions | null {
  const mine = options.providerOptions?.[PROVIDER_KEY];
  if (mine !== undefined && v.is(HasExtraBody, mine) && mine.extra_body !== undefined) return null;
  return {
    ...options,
    providerOptions: {
      ...options.providerOptions,
      [PROVIDER_KEY]: { ...mine, extra_body: { enable_thinking: false } },
    },
  };
}

/** `content` with the empty block removed from the start of its first text part. */
export function stripEmptyThinkFromContent(content: readonly LanguageModelV4Content[]): LanguageModelV4Content[] {
  const first = content.findIndex((part) => part.type === 'text');
  return content.map((part, i) =>
    i === first && part.type === 'text' && part.text.startsWith(EMPTY_THINK_BLOCK)
      ? { ...part, text: part.text.slice(EMPTY_THINK_BLOCK.length) }
      : part,
  );
}

/**
 * `source` with the empty block removed from the start of its text. The block
 * can arrive in pieces, so the first deltas are held while they can still be
 * its start. Text that turns out to be something else is given back in full.
 */
export function stripEmptyThinkFromStream(
  source: ReadableStream<LanguageModelV4StreamPart>,
): ReadableStream<LanguageModelV4StreamPart> {
  /** The text held so far. `null` once the start of the answer is decided. */
  let held: string | null = '';
  /** The last delta that was held: what is given back takes its shape. */
  let last: Extract<LanguageModelV4StreamPart, { type: 'text-delta' }> | null = null;

  return source.pipeThrough(
    new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
      transform(part, controller) {
        if (held === null) {
          controller.enqueue(part);
          return;
        }
        if (part.type !== 'text-delta') {
          // The text ended, or the stream did, before the start was decided.
          if ((part.type === 'text-end' || part.type === 'finish') && last !== null && held.length > 0) {
            controller.enqueue({ ...last, delta: held });
            held = null;
          }
          controller.enqueue(part);
          return;
        }
        const text: string = held + part.delta;
        if (text.startsWith(EMPTY_THINK_BLOCK)) {
          held = null;
          const rest = text.slice(EMPTY_THINK_BLOCK.length);
          if (rest.length > 0) controller.enqueue({ ...part, delta: rest });
        } else if (EMPTY_THINK_BLOCK.startsWith(text)) {
          held = text;
          last = part;
        } else {
          held = null;
          controller.enqueue({ ...part, delta: text });
        }
      },
      flush(controller) {
        if (held !== null && held.length > 0 && last !== null) controller.enqueue({ ...last, delta: held });
      },
    }),
  );
}

/** `inner`, with thinking off and the empty block removed (see the head of this file). */
export function withoutThinking(inner: LanguageModelV4): LanguageModelV4 {
  return withCalls(inner, {
    doGenerate: async (options) => {
      const off = thinkingOffOptions(options);
      if (off === null) return inner.doGenerate(options);
      const result = await inner.doGenerate(off);
      return { ...result, content: stripEmptyThinkFromContent(result.content) };
    },
    doStream: async (options) => {
      const off = thinkingOffOptions(options);
      if (off === null) return inner.doStream(options);
      const result = await inner.doStream(off);
      return { ...result, stream: stripEmptyThinkFromStream(result.stream) };
    },
  });
}
