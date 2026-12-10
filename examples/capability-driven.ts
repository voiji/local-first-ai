/**
 * Capability-driven routing — the router reads each call's shape and
 * filters entries that can't serve it. No manual model selection.
 *
 * Three demonstrations of how call options drive routing:
 *
 *   - Tools required → entries with capabilities.tools=false drop out.
 *   - Vision content → entries with capabilities.vision=false drop out.
 *   - Long-context prompt → entries with contextWindow < requested length drop out.
 *
 * The router emits a `'capability-mismatch'` event when every candidate
 * is filtered out, so you can surface a useful error rather than an
 * opaque "no eligible candidates" message.
 */
import { generateText } from 'ai';
import { createRouter } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from './env';

const { model, control } = createRouter({
  providers: {
    anthropic: env.ANTHROPIC_API_KEY,
    openai: env.OPENAI_API_KEY,
    local: [webllm, transformersJs, promptApi],
  },
});

// Surface routing decisions for debugging.
control.on('capability-mismatch', (e) => {
  console.warn('No entry matched these capabilities:', e.caps, e.droppedReasons);
});

// 1) Tool-use call — when AI SDK passes `tools` into `doGenerate`, the
//    router infers tools=true and drops entries with capabilities.tools=false.
//    prompt-api/text (no tools), most small webllm entries → filtered out.
//    Anthropic Sonnet, GPT-4o, Gemini 2.5 — all stay in the pool.
//    See examples/quality-override.ts for how to bias the within-pool ranking.
const agent = await generateText({
  model,
  prompt: 'What is 1234 * 5678?',
  // tools: { calculator: ... }  // pass real AI SDK tools here
});
console.log('agent:', agent.text);

// 2) Vision content — image parts in the prompt set vision=true on the
//    inferred capabilities. Non-vision models drop out before ranking.
const vision = await generateText({
  model,
  prompt: [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'What is in this image?' },
        { type: 'image', image: 'https://example.com/cat.jpg' },
      ],
    },
  ],
});
console.log('vision:', vision.text);

// 3) Long-context prompt — exceeds the LONG_CONTEXT_TOKENS threshold
//    (~8000 tokens). Entries with smaller contextWindow drop out.
//    Default ranking still applies among the remaining pool.
const long = await generateText({
  model,
  prompt: 'Summarize: ' + 'lorem ipsum '.repeat(2000),
});
console.log('long:', long.text);
