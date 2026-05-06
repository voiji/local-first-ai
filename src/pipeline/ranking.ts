import type { RegistryEntry } from '../registry';

export function rank(entries: readonly RegistryEntry[]): readonly RegistryEntry[] {
  return [...entries].sort((a, b) => b.quality - a.quality);
}
