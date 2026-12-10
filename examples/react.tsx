/**
 * React integration via `useSyncExternalStore`. Each Signal's
 * (subscribe, get) pair is exactly what useSyncExternalStore expects;
 * no adapter library needed.
 */
import { useSyncExternalStore } from 'react';
import type { Control } from 'local-first-ai';

export function EngineStatus({ control }: { control: Control }) {
  const status = useSyncExternalStore(control.status.subscribe, control.status.get);
  const progress = useSyncExternalStore(control.progress.subscribe, control.progress.get);
  const current = useSyncExternalStore(control.current.subscribe, control.current.get);

  if (status === 'preparing') {
    return <p>Loading better model… {Math.round((progress ?? 0) * 100)}%</p>;
  }
  return <p>{current.id}</p>;
}
