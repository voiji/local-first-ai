import type { RequiredCapabilities } from './capability';

/**
 * Single source of truth for the long-context threshold. The router
 * counts characters in the prompt (cheap, no tokenizer dependency); the
 * eligibility filter compares the registry's contextWindow (in tokens)
 * against the same threshold. Char-to-token ratio is ~4 for English
 * (DESIGN.md§111).
 */
export const LONG_CONTEXT_TOKENS = 8_000;
export const CHARS_PER_TOKEN = 4;
export const LONG_CONTEXT_CHARS = LONG_CONTEXT_TOKENS * CHARS_PER_TOKEN;

/**
 * No capability required: the view of a router outside any one call.
 * `control.candidates`, `control.current` and the preparation targets are
 * computed against it.
 */
export const NO_CAPS: RequiredCapabilities = { tools: false, json: false, vision: false, longContext: false };

/**
 * The default of `Config.minLocalQuality`: the floor between local models
 * and the cloud. A local model whose score is below it does not serve while
 * a cloud model is eligible by policy. Read in one place,
 * `localFloorOf` in `src/pipeline/policy.ts`.
 */
export const DEFAULT_MIN_LOCAL_QUALITY = 0.5;
