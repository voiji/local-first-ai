/**
 * The single place where DOM globals get type-asserted into shape.
 * Every accessor returns a Result; consumers never cast.
 *
 * Adding a new DOM accessor: define a return type, do the narrowing
 * with `as` here (allowed only in this directory), and return Ok/Err.
 */
import { Result } from 'better-result';

interface MinimalGPUAdapter {
  limits: { maxBufferSize: number };
}

interface MinimalGPU {
  requestAdapter(): Promise<MinimalGPUAdapter | null>;
}

export type { MinimalGPU, MinimalGPUAdapter };

export function getGPU(): Result<MinimalGPU, 'unsupported'> {
  if (typeof navigator === 'undefined') return Result.err('unsupported');
  const gpu = (navigator as Navigator & { gpu?: MinimalGPU }).gpu;
  return gpu ? Result.ok(gpu) : Result.err('unsupported');
}

export function getNavigatorMemoryGB(): Result<number, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof mem === 'number' ? Result.ok(mem) : Result.err('unavailable');
}

export function getNavigatorConcurrency(): Result<number, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const n = navigator.hardwareConcurrency;
  return typeof n === 'number' && n > 0 ? Result.ok(n) : Result.err('unavailable');
}

interface MinimalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getSessionStorage(): Result<MinimalStorage, 'unavailable'> {
  if (typeof globalThis === 'undefined') return Result.err('unavailable');
  const s = (globalThis as { sessionStorage?: MinimalStorage }).sessionStorage;
  return s ? Result.ok(s) : Result.err('unavailable');
}
