import { modelIdOrThrow } from '../types/branded';
import type { RegistryEntry } from './index';

/**
 * Transformers.js models bundled in the v1 registry. Quality scores
 * are conservative; the runtime supports both WebGPU and WASM (CPU
 * fallback), so vramMB is a soft preference rather than a hard
 * requirement — the engine adapts. We still record vramMB so the
 * availability gate can flag entries that won't fit.
 */
export const transformersJs: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct'),
    provider: 'transformers-js',
    local: true,
    quality: 0.35,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 200,
    sizeMB: 730,
    vramMB: 800,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Qwen3-0.6B-ONNX'),
    provider: 'transformers-js',
    local: true,
    quality: 0.42,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_768 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: 600,
    vramMB: 700,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Llama-3.2-1B-Instruct'),
    provider: 'transformers-js',
    local: true,
    quality: 0.5,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 350,
    sizeMB: 1200,
    vramMB: 1300,
    builtIn: false,
  },
];
