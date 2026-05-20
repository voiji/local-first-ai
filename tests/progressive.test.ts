import { describe, expect, it } from 'bun:test';
import { smartRouter } from '../src';
import type { AvailabilitySnapshot } from '../src/availability';
import type { PrepErrorEvent, UpgradeEvent } from '../src/events';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';

// HF Open LLM v2 ranks Llama-3.2-3B (newer post-training) above
// Llama-3.1-8B (older-gen larger). Prep targets the highest-quality
// uncached webllm entry — which is the 3B variant on the current
// benchmarks. Update if a future refresh shifts the leader.
const TARGET = modelIdOrThrow('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC');

const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

const callOptions = () => ({
  prompt: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
});

const fullDevice: AvailabilitySnapshot = {
  device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000 },
  cachedModels: new Set<ModelId>(),
};

describe('smartRouter progressive enhancement', () => {
  it('cold start → fallback serves first call → prep ready → upgrade fires → current swaps', async () => {
    const upgrades: UpgradeEvent[] = [];
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          await wait(5);
          onProgress(0.5);
          await wait(5);
          onProgress(1);
        },
      },
    );

    const initialCurrent = r.control.current.get();
    expect(initialCurrent.provider).toBe('anthropic');
    expect(initialCurrent.local).toBe(false);

    r.control.on('upgrade', (e) => upgrades.push(e));

    // Trigger prep. doGenerate will fail (no fetch mock for anthropic) but
    // wrapWithPrepTrigger fires prepare.start() synchronously before the
    // failover loop runs.
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(50);

    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]?.from).toBe(initialCurrent.id);
    expect(upgrades[0]?.to).toBe(TARGET);
    expect(r.control.current.get().id).toBe(TARGET);
    expect(r.control.current.get().local).toBe(true);
  });

  it('budget exceeded → prep downgrades → no upgrade event → current stays on fallback', async () => {
    const upgrades: UpgradeEvent[] = [];
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: (_id, signal) =>
          new Promise<void>((_, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
        prepBudgetMs: 30,
      },
    );

    const initialCurrent = r.control.current.get();
    r.control.on('upgrade', (e) => upgrades.push(e));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(80);

    expect(upgrades).toHaveLength(0);
    expect(r.control.current.get().id).toBe(initialCurrent.id);
    expect(r.control.status.get()).toBe('ready');
    expect(r.control.progress.get()).toBeNull();
  });

  it('progress signal cycles null → 0 → ... → null on success', async () => {
    const progressTrace: (number | null)[] = [];
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          onProgress(0.25);
          await wait(5);
          onProgress(1);
        },
      },
    );
    progressTrace.push(r.control.progress.get());
    r.control.progress.subscribe((p) => progressTrace.push(p));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(40);

    expect(progressTrace[0]).toBeNull();
    expect(progressTrace).toContain(0);
    expect(progressTrace).toContain(0.25);
    expect(progressTrace).toContain(1);
    expect(progressTrace[progressTrace.length - 1]).toBeNull();
  });

  it("status signal cycles 'ready' → 'preparing' → 'ready' on success", async () => {
    const statusTrace: ('ready' | 'preparing')[] = [];
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          await wait(5);
          onProgress(1);
        },
      },
    );
    statusTrace.push(r.control.status.get());
    r.control.status.subscribe((s) => statusTrace.push(s));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(40);

    expect(statusTrace).toEqual(['ready', 'preparing', 'ready']);
  });

  it('does not trigger prep when no GPU is available', async () => {
    const upgrades: UpgradeEvent[] = [];
    let loaderCalls = 0;
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: { device: { hasGPU: false, gpuMaxBuffer: 0 }, cachedModels: new Set() },
        loadEngine: async () => {
          loaderCalls++;
        },
      },
    );
    r.control.on('upgrade', (e) => upgrades.push(e));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(30);

    expect(loaderCalls).toBe(0);
    expect(upgrades).toHaveLength(0);
  });

  it('does not trigger prep when every local entry is already cached', async () => {
    let loaderCalls = 0;
    const allLocalCached = new Set<ModelId>([
      modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k'),
      modelIdOrThrow('transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct'),
      modelIdOrThrow('transformers-js/onnx-community/Qwen3-0.6B-ONNX'),
    ]);
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: { device: fullDevice.device, cachedModels: allLocalCached },
        loadEngine: async () => {
          loaderCalls++;
        },
      },
    );
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(30);

    expect(loaderCalls).toBe(0);
  });

  it('picks transformers-js entry as prep target when all webllm entries are cached', async () => {
    const allWebllmCached = new Set<ModelId>([
      modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k'),
    ]);
    const preppedTargets: ModelId[] = [];
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: { device: fullDevice.device, cachedModels: allWebllmCached },
        loadEngine: async (target) => {
          preppedTargets.push(target);
        },
      },
    );
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(30);

    // Qwen3-0.6B isn't on any public benchmark we wire (HF v2 has no
    // entry, AA's floor is above sub-1B) — its catalog quality is 0
    // (qualitySource: 'unknown'). The default device fixture has a 2GB
    // tab memory budget (FALLBACK_DEVICE_MEMORY_GB × 0.5), which
    // excludes the larger transformers-js entries (Qwen2.5-1.5B at
    // 3500 MB peak, Llama-3.2-1B at 3000 MB peak). Remaining eligible:
    //   - SmolLM2-360M-Instruct (no peakMemoryMB declared → no gate)
    //   - Qwen3-0.6B (1300 MB peak, fits)
    // SmolLM2 wins by quality (0.059 > 0).
    expect(preppedTargets).toEqual([modelIdOrThrow('transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct')]);
  });

  it('repeated calls do not re-trigger prep (idempotent first-call wrapper)', async () => {
    let loaderCalls = 0;
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          loaderCalls++;
          onProgress(1);
        },
      },
    );
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(30);

    expect(loaderCalls).toBe(1);
  });

  it('control.warm() triggers prep before any doGenerate call', async () => {
    let loaderCalls = 0;
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          loaderCalls++;
          onProgress(1);
        },
      },
    );

    expect(loaderCalls).toBe(0);
    r.control.warm();
    await wait(30);
    expect(loaderCalls).toBe(1);
  });

  it('control.warm() is idempotent — repeated calls do not re-prep', async () => {
    let loaderCalls = 0;
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          loaderCalls++;
          onProgress(1);
        },
      },
    );

    r.control.warm();
    r.control.warm();
    r.control.warm();
    await wait(30);
    expect(loaderCalls).toBe(1);
  });

  it('rotates to next prep target after first fails; prep-error fires with final=false', async () => {
    const tried: ModelId[] = [];
    const prepErrors: PrepErrorEvent[] = [];
    const upgrades: UpgradeEvent[] = [];
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (id, _signal, onProgress) => {
          tried.push(id);
          if (tried.length === 1) throw new Error('first target boom');
          onProgress(1);
        },
      },
    );
    r.control.on('prep-error', (e) => prepErrors.push(e));
    r.control.on('upgrade', (e) => upgrades.push(e));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(80);

    expect(tried.length).toBeGreaterThanOrEqual(2);
    expect(prepErrors).toHaveLength(1);
    expect(prepErrors[0]?.final).toBe(false);
    expect(prepErrors[0]?.id).toBe(tried[0] as string);
    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]?.to).toBe(tried[1] as string);
  });

  it('emits prep-error with final=true after every candidate fails', async () => {
    const tried: ModelId[] = [];
    const prepErrors: PrepErrorEvent[] = [];
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: fullDevice,
        loadEngine: async (id) => {
          tried.push(id);
          throw new Error(`${id} boom`);
        },
      },
    );
    r.control.on('prep-error', (e) => prepErrors.push(e));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await wait(200);

    expect(prepErrors.length).toBeGreaterThanOrEqual(1);
    const last = prepErrors[prepErrors.length - 1];
    expect(last?.final).toBe(true);
    // No target was tried twice — health filter prevents re-selection.
    const uniqueTried = new Set(tried);
    expect(uniqueTried.size).toBe(tried.length);
    // Every non-final prep-error has final=false.
    for (let i = 0; i < prepErrors.length - 1; i++) {
      expect(prepErrors[i]?.final).toBe(false);
    }
  });

  it('control.warm() is a no-op when no prep target exists (everything cached)', async () => {
    let loaderCalls = 0;
    const allCached = new Set<ModelId>([
      modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC'),
      modelIdOrThrow('webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k'),
      modelIdOrThrow('transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct'),
      modelIdOrThrow('transformers-js/onnx-community/Qwen3-0.6B-ONNX'),
      modelIdOrThrow('transformers-js/onnx-community/Llama-3.2-1B-Instruct'),
      modelIdOrThrow('transformers-js/onnx-community/Qwen2.5-1.5B-Instruct'),
    ]);
    const r = smartRouter(
      { providers: { anthropic: 'sk-test', local: true } },
      {
        availability: { device: fullDevice.device, cachedModels: allCached },
        loadEngine: async () => {
          loaderCalls++;
        },
      },
    );

    r.control.warm();
    await wait(30);
    expect(loaderCalls).toBe(0);
  });
});
