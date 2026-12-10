/** The prompt of the peak-memory measurement. The implementation is `prompt.mjs`, so Node runs it with no build. */
export declare const FILLER: readonly string[];
/** The question and `sentences` sentences of FILLER, cycled. */
export declare function promptOf(sentences: number): string;
