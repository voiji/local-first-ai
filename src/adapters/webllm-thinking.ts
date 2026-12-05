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
 *   2. It removes the one empty block from the start of the answer, whoever
 *      asked for no thinking. An empty block carries nothing.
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

type TextDelta = Extract<LanguageModelV4StreamPart, { type: 'text-delta' }>;

/** Whether the MLC build `suffix` thinks unless told not to. */
export function thinksByDefault(suffix: string): boolean {
  return suffix.startsWith('Qwen3.5-') || suffix.startsWith('Qwen3-');
}

/**
 * `options` with thinking turned off. `null` when the caller gave an
 * `extra_body` for this provider: the options then go out as the caller wrote them.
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
  /**
   * The text held so far, and the delta that takes it when it is given back.
   * `null` once the start of the answer is decided. Only the first text block
   * is looked at: a delta of another block decides the start as it is.
   */
  let held: { text: string; last: TextDelta } | null | undefined;

  const giveBack = (controller: TransformStreamDefaultController<LanguageModelV4StreamPart>): void => {
    if (held !== null && held !== undefined) controller.enqueue({ ...held.last, delta: held.text });
    held = null;
  };

  return source.pipeThrough(
    new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
      transform(part, controller) {
        if (held === null) {
          controller.enqueue(part);
          return;
        }
        if (part.type !== 'text-delta') {
          // The text ended, or the stream did, before the start was decided.
          if (part.type === 'text-end' || part.type === 'finish') giveBack(controller);
          controller.enqueue(part);
          return;
        }
        if (held !== undefined && held.last.id !== part.id) {
          // A second text block began: the first was no empty block.
          giveBack(controller);
          controller.enqueue(part);
          return;
        }
        const text = (held?.text ?? '') + part.delta;
        if (text.startsWith(EMPTY_THINK_BLOCK)) {
          held = null;
          const rest = text.slice(EMPTY_THINK_BLOCK.length);
          if (rest.length > 0) controller.enqueue({ ...part, delta: rest });
        } else if (EMPTY_THINK_BLOCK.startsWith(text)) {
          held = { text, last: part };
        } else {
          held = null;
          controller.enqueue({ ...part, delta: text });
        }
      },
      flush(controller) {
        giveBack(controller);
      },
    }),
  );
}

/** `inner`, with thinking off and the empty block removed (see the head of this file). */
export function withoutThinking(inner: LanguageModelV4): LanguageModelV4 {
  return withCalls(inner, {
    doGenerate: async (options) => {
      const result = await inner.doGenerate(thinkingOffOptions(options) ?? options);
      return { ...result, content: stripEmptyThinkFromContent(result.content) };
    },
    doStream: async (options) => {
      const result = await inner.doStream(thinkingOffOptions(options) ?? options);
      return { ...result, stream: stripEmptyThinkFromStream(result.stream) };
    },
  });
}
