import type { LanguageModelV4CallOptions, LanguageModelV4Prompt } from '@ai-sdk/provider';
import { LONG_CONTEXT_CHARS } from './constants';

export { LONG_CONTEXT_CHARS };

export interface RequiredCapabilities {
  readonly tools: boolean;
  readonly json: boolean;
  readonly vision: boolean;
  readonly longContext: boolean;
}

export function inferCapabilities(options: LanguageModelV4CallOptions): RequiredCapabilities {
  const tools = (options.tools?.length ?? 0) > 0;
  const json = options.responseFormat?.type === 'json';

  let vision = false;
  for (const msg of options.prompt) {
    if (msg.role === 'system') continue;
    for (const part of msg.content) {
      if (part.type === 'file' && isImageMediaType(part.mediaType)) vision = true;
    }
  }

  return { tools, json, vision, longContext: countPromptTextChars(options.prompt) > LONG_CONTEXT_CHARS };
}

/**
 * The one count of the text in a prompt, in characters. `inferCapabilities` uses it
 * for `longContext`. The router uses it for its request-size estimate.
 *
 * Counted: the content of a system message, every `text` part, and every `file` part
 * that carries inline text (`data.type === 'text'`), whatever its media type. A long
 * document sent inline is as long as the same text in a `text` part.
 *
 * Not counted: a `file` part whose data is bytes, a base64 string, a URL or a
 * provider reference. The router cannot know how many tokens such a file becomes.
 * Reasoning parts, tool calls and tool results are not counted.
 */
export function countPromptTextChars(prompt: LanguageModelV4Prompt): number {
  let chars = 0;
  for (const msg of prompt) {
    if (msg.role === 'system') {
      chars += msg.content.length;
      continue;
    }
    for (const part of msg.content) {
      if (part.type === 'text') {
        chars += part.text.length;
      } else if (part.type === 'file' && part.data.type === 'text') {
        chars += part.data.text.length;
      }
    }
  }
  return chars;
}

/**
 * V4 file parts carry either a full IANA media type (`image/png`) or only its
 * top-level segment (`image`); ai@7 sends `image` when it cannot detect a subtype.
 */
function isImageMediaType(mediaType: string): boolean {
  return mediaType === 'image' || mediaType.startsWith('image/');
}
