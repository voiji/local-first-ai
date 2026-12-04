import type { Control, ControlEventMap } from '../../src';
import type { Signal } from '../../src/signal';

/**
 * Resolve when `signal` holds a value satisfying `predicate`: immediately if
 * it already does, otherwise on the first change that does. Waits on the
 * thing itself, never on elapsed time, so machine load cannot make it flaky.
 * A value that never arrives surfaces as the test timeout, not a silent pass.
 */
export function untilSignal<T>(signal: Signal<T>, predicate: (value: T) => boolean): Promise<T> {
  const current = signal.get();
  if (predicate(current)) return Promise.resolve(current);
  return new Promise<T>((resolve) => {
    const unsubscribe = signal.subscribe((value) => {
      if (!predicate(value)) return;
      unsubscribe();
      resolve(value);
    });
  });
}

/**
 * Resolve with the first `event` from `control` whose payload satisfies
 * `predicate`. Subscribe BEFORE the action that causes the event: an event
 * emitted earlier is not replayed.
 */
export function untilEvent<E extends keyof ControlEventMap>(
  control: Pick<Control, 'on'>,
  event: E,
  predicate: (payload: ControlEventMap[E]) => boolean = () => true,
): Promise<ControlEventMap[E]> {
  return new Promise<ControlEventMap[E]>((resolve) => {
    const unsubscribe = control.on(event, (payload) => {
      if (!predicate(payload)) return;
      unsubscribe();
      resolve(payload);
    });
  });
}
