/**
 * Paid probes for cloud catalog values that no /models listing states
 * (board row ai-router-yo8). A person runs it by hand, with the keys in an
 * env file, and edits the catalog from what it prints. It writes no file.
 *
 *   bun --env-file=<path to .env> scripts/probe-cloud-flags.ts nvidia-models
 *   bun --env-file=<path to .env> scripts/probe-cloud-flags.ts google-fc <model> [attempts] [waitMinutes] [ANY]
 *   bun --env-file=<path to .env> scripts/probe-cloud-flags.ts nvidia-ctx <model> <words>
 *
 * google-fc sends one generateContent call with one function declaration and
 * prints whether the answer holds a functionCall part. On 429 or 503 it waits
 * and tries again, up to `attempts` calls (default 5) spread over at least
 * 30 minutes. With ANY, the call sets functionCallingConfig mode ANY, which
 * asks the model to call a function: use it when a plain call answers 200
 * with text only, before recording `tools: false`.
 *
 * nvidia-ctx sends one chat completion whose prompt is `words` repeats of one
 * short word, with max_tokens 1, and prints the status and the start of the
 * body. A context error of the API names the limit.
 *
 * No key is printed: every printed body has the key taken out first.
 */

export {};

const NVIDIA_BASE = 'https://integrate.api.nvidia.com/v1';
const GOOGLE_BASE = 'https://generativelanguage.googleapis.com/v1beta';

function key(name: string): string {
  const value = (process.env[name] ?? '').trim();
  if (value.length === 0) throw new Error(`${name} is not set; pass --env-file`);
  return value;
}

function excerpt(body: string, secret: string, max = 600): string {
  const redacted = body.split(secret).join('<redacted>');
  const flat = redacted.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function stamp(): string {
  return new Date().toISOString();
}

async function nvidiaModels(): Promise<void> {
  const k = key('NVIDIA_API_KEY');
  const r = await fetch(`${NVIDIA_BASE}/models`, { headers: { Authorization: `Bearer ${k}` } });
  const body = await r.text();
  console.log(`${stamp()} GET /models -> HTTP ${r.status}`);
  const parsed: unknown = JSON.parse(body);
  const data = typeof parsed === 'object' && parsed !== null && 'data' in parsed ? parsed.data : [];
  for (const entry of Array.isArray(data) ? data : []) {
    const text = JSON.stringify(entry);
    if (text.includes('nemotron-3-ultra-550b-a55b') || text.includes('nemotron-3.5-lightning-30b-a3b')) {
      console.log(excerpt(text, k, 2000));
    }
  }
}

async function nvidiaContext(model: string, words: number): Promise<void> {
  const k = key('NVIDIA_API_KEY');
  const prompt = 'apple '.repeat(words);
  const r = await fetch(`${NVIDIA_BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: 1 }),
  });
  const body = await r.text();
  console.log(`${stamp()} ${model} words=${words} -> HTTP ${r.status}`);
  console.log(excerpt(body, k));
}

const WEATHER_TOOL = {
  functionDeclarations: [
    {
      name: 'get_weather',
      description: 'Returns the current weather for a city.',
      parameters: {
        type: 'OBJECT',
        properties: { city: { type: 'STRING', description: 'The city name.' } },
        required: ['city'],
      },
    },
  ],
};

async function googleFunctionCall(
  model: string,
  attempts: number,
  waitMinutes: number,
  forceCall: boolean,
): Promise<void> {
  const k = key('GOOGLE_API_KEY');
  const request: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: 'What is the weather in Paris right now? Use the tool.' }] }],
    tools: [WEATHER_TOOL],
  };
  if (forceCall) request.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const r = await fetch(`${GOOGLE_BASE}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': k, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    const body = await r.text();
    console.log(`${stamp()} ${model} attempt ${attempt}/${attempts} -> HTTP ${r.status}`);
    if (r.ok) {
      const call = /"functionCall"\s*:\s*\{[^}]*\}[^}]*\}/.exec(body);
      console.log(call !== null ? `functionCall: ${excerpt(call[0], k)}` : `no functionCall: ${excerpt(body, k)}`);
      return;
    }
    console.log(excerpt(body, k, 3000));
    if (r.status !== 429 && r.status !== 503) return;
    if (attempt < attempts) {
      console.log(`${stamp()} waiting ${waitMinutes} min`);
      await Bun.sleep(waitMinutes * 60_000);
    }
  }
}

const [mode, a, b, c, d] = process.argv.slice(2);
if (mode === 'nvidia-models') await nvidiaModels();
else if (mode === 'nvidia-ctx' && a !== undefined && b !== undefined) await nvidiaContext(a, Number(b));
else if (mode === 'google-fc' && a !== undefined)
  await googleFunctionCall(a, Number(b ?? 5), Number(c ?? 8), d === 'ANY');
else {
  console.error('usage: nvidia-models | nvidia-ctx <model> <words> | google-fc <model> [attempts] [waitMinutes] [ANY]');
  process.exit(2);
}
