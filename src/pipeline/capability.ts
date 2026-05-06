import type { LanguageModelV3CallOptions } from '@ai-sdk/provider';

export const LONG_CONTEXT_CHARS = 32_000;

export interface RequiredCapabilities {
  readonly tools: boolean;
  readonly json: boolean;
  readonly vision: boolean;
  readonly longContext: boolean;
}

export function inferCapabilities(options: LanguageModelV3CallOptions): RequiredCapabilities {
  const tools = (options.tools?.length ?? 0) > 0;
  const json = options.responseFormat?.type === 'json';

  let vision = false;
  let charCount = 0;

  for (const msg of options.prompt) {
    if (typeof msg.content === 'string') {
      charCount += msg.content.length;
      continue;
    }
    for (const part of msg.content) {
      if (part.type === 'text') {
        charCount += part.text.length;
      } else if (part.type === 'file' && part.mediaType.startsWith('image/')) {
        vision = true;
      }
    }
  }

  return { tools, json, vision, longContext: charCount > LONG_CONTEXT_CHARS };
}
