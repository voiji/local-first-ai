/**
 * Override UI exposing the router's candidate pool. Lets the user pick
 * a specific model when the router's automatic choice surprises them.
 * Builds directly on `control.candidates` — the same signal the router
 * uses internally.
 */
import { useSyncExternalStore } from 'react';
import type { Control } from 'local-first-ai';

interface Props {
  control: Control;
  onPick: (id: string) => void;
}

export function ModelPicker({ control, onPick }: Props) {
  const candidates = useSyncExternalStore(control.candidates.subscribe, control.candidates.get);
  const eligible = candidates.filter((c) => c.available);

  return (
    <select onChange={(e) => onPick(e.target.value)}>
      <option value="">Auto ({eligible[0]?.id ?? 'no candidate available'})</option>
      {eligible.slice(1).map((c) => (
        <option key={c.id} value={c.id}>
          {c.id} (score {c.score.toFixed(2)})
        </option>
      ))}
    </select>
  );
}
