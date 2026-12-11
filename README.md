# local-first-ai

Many of your users already have a language model on their own device. Chrome ships Gemini Nano, and a laptop with WebGPU can run a small model. local-first-ai gives you one Vercel AI SDK model for all of them. If a local model is good enough, it answers. If not, your cloud provider answers. With a cloud provider set up, a call does not wait for a download: the cloud answers while a local model downloads in the background, and later calls run on the device.

```text
[local-first-ai] probe: Gemini Nano not available · WebGPU yes · transformers.js yes · cloud key no · downloaded: none
[local-first-ai] ranking (✓ can answer now, score in brackets):
1. ✗ webllm/Qwen3.5-9B-q4f16_1-MLC (0.83)
2. ✗ webllm/Qwen3.5-4B-q4f16_1-MLC (0.79)
3. ✗ prompt-api/text (0.67)
6. ✓ transformers-js/onnx-community/Qwen2.5-1.5B-Instruct (0.32)
[local-first-ai] serving: transformers-js/onnx-community/Qwen2.5-1.5B-Instruct (local)
```

That is the console of [Domain Divining](https://domain-diving.vercel.app) in a Chrome with Gemini Nano turned off and no cloud key. Nothing better is ready, so a small local model answers. The list is shortened here.

## See it run

[Domain Divining](https://domain-diving.vercel.app) suggests domain names with this library ([source](https://github.com/voiji/domain-diving)). Open it in Chrome, Safari and Firefox, and open the console in each. The `[local-first-ai]` lines show what the probe found, how the models rank, and which model answers. The answer changes with the browser and the device.

## Install

```sh
npm install local-first-ai ai
```

It needs `ai@^7` and Node 22 or later. The cloud providers come with it. Each local engine is optional, and you install only the ones you use:

```sh
npm install @browser-ai/web-llm @mlc-ai/web-llm                    # WebLLM (needs WebGPU)
npm install @browser-ai/transformers-js @huggingface/transformers  # transformers.js (experimental)
npm install @browser-ai/core                                       # Chrome's built-in model
```

## Use

```ts
import { streamText } from 'ai';
import { createRouter, probeBrowser } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';

const local = [webllm, transformersJs, promptApi];
const { model, control } = createRouter(
  { providers: { anthropic: key, local } },
  { availability: await probeBrowser({ local }) },
);
const result = streamText({ model, prompt: 'Explain in two sentences what a router does.' });
for await (const chunk of result.textStream) write(chunk);
```

`model` works anywhere the AI SDK takes a model. `probeBrowser` reads the device once: WebGPU, memory, and the models already in the browser cache. Pass it the same engines as the router. A cloud-only app imports no engine and leaves out `local`.

Do not put a real provider key in a browser page. Pass a session token and the `baseURL` of your own server. [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) shows how.

`control` tells your interface what happens. `show` and `write` are your own functions:

```ts
control.current.subscribe(({ id, local }) => show(`${id} ${local ? 'on this device' : 'in the cloud'}`));
control.on('upgrade', ({ from, to }) => show(`${from} → ${to}`));
```

[`examples/`](examples/) has one file per pattern, for example privacy first, pinned models, your own quality numbers, React and Svelte.

## How it picks

For each call, the router drops the models that cannot take it (tools, images, JSON, a long prompt) or that your policy rules out. Then it calls the first healthy model in this order:

1. The browser's built-in model (Chrome's Prompt API).
2. A local model that is already downloaded.
3. A cloud model.
4. A local model that is slow on this device, because it has no GPU.
5. A local model that is not downloaded yet.

Inside a group, the higher quality number wins. If a model fails before its first output, the router tries the next one. A stream stays on one model from its first output to its end.

A small local model is fast and free, but its answers can be poor. So a local model replaces the cloud only above a quality floor, `minLocalQuality`, 0.5 by default. Set it to 0 to see the local path on any device with WebGPU.

## What to expect today

With a cloud provider and the defaults:

- Chrome with Gemini Nano on the device: the cloud answers while Nano warms up, which took 24 to 33 seconds in our runs. Then Nano answers what it can take, and the cloud takes tools, images and long prompts.
- Chrome or Edge with WebGPU on a device that reports 16 GB or more: the cloud answers first, and a WebLLM model of 1 GB to 2.3 GB downloads in the background. Later calls run on the device.
- Every other browser and device: the cloud answers.

Some limits:

- The router asks Chrome about Gemini Nano once, at the probe. If the model was not ready then, the router does not use it. Probe again and make a new router, for example on the next page load.
- The router never starts the Gemini Nano download.
- A cloud call has no time limit here. Pass an `abortSignal` or the `timeout` option of `ai`.
- transformers.js is experimental, and its models are below the default floor.

[`docs/REFERENCE.md`](docs/REFERENCE.md) has the measurements behind these numbers, every option, error and event, and the full list of limits.

## More

- [`docs/REFERENCE.md`](docs/REFERENCE.md): options, errors, events, stalls and slow models, every limit, and what stays stable.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): where the provider keys live, and what a browser page needs.
- [`docs/DESIGN.md`](docs/DESIGN.md): the design and its reasons.
- [`docs/LADDER.md`](docs/LADDER.md): the model catalogs and the quality numbers.
- [`CHANGELOG.md`](CHANGELOG.md): what is in each release.

## License

MIT
