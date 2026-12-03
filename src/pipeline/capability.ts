import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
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
  let charCount = 0;

  for (const msg of options.prompt) {
    if (msg.role === 'system') {
      charCount += msg.content.length;
      continue;
    }
    for (const part of msg.content) {
      if (part.type === 'text') {
        charCount += part.text.length;
      } else if (part.type === 'file' && isImageMediaType(part.mediaType)) {
        vision = true;
      }
    }
  }

  return { tools, json, vision, longContext: charCount > LONG_CONTEXT_CHARS };
}

/**
 * V4 file parts carry either a full IANA media type (`image/png`) or only its
 * top-level segment (`image`); ai@7 sends `image` when it cannot detect a subtype.
 */
function isImageMediaType(mediaType: string): boolean {
  return mediaType === 'image' || mediaType.startsWith('image/');
}
