import type {
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import { type AttemptRecord, classifyError, isAbort, RouterError } from './errors';
import type { RegistryEntry } from './registry';
import { pickCandidates, type RouterDeps } from './router';

const COMMITTING_TYPES: ReadonlySet<LanguageModelV4StreamPart['type']> = new Set(['text-delta', 'tool-call']);

export function isCommitPart(part: LanguageModelV4StreamPart): boolean {
  return COMMITTING_TYPES.has(part.type);
}

export async function streamWithFailover(
  deps: RouterDeps,
  options: LanguageModelV4CallOptions,
): Promise<LanguageModelV4StreamResult> {
  const candidates = pickCandidates(deps, options);
  if (candidates.length === 0) {
    throw new RouterError([], 'no-eligible-candidates');
  }

  const attempts: AttemptRecord[] = [];
  for (const entry of candidates) {
    const outcome = await tryCandidate(deps, entry, options);
    if (outcome.kind === 'committed') {
      deps.events?.emitAttempt({ id: entry.id, ok: true });
      return outcome.result;
    }
    if (outcome.kind === 'aborted') throw outcome.error;
    deps.events?.emitAttempt({ id: entry.id, ok: false, error: outcome.attempt.error });
    attempts.push(outcome.attempt);
  }
  throw new RouterError(attempts, 'all-exhausted');
}

type Outcome =
  | { kind: 'committed'; result: LanguageModelV4StreamResult }
  | { kind: 'aborted'; error: unknown }
  | { kind: 'attempt'; attempt: AttemptRecord };

async function tryCandidate(
  deps: RouterDeps,
  entry: RegistryEntry,
  options: LanguageModelV4CallOptions,
): Promise<Outcome> {
  const start = deps.now();

  let result: LanguageModelV4StreamResult;
  try {
    result = await deps.resolveModel(entry).doStream(options);
  } catch (err) {
    if (isAbort(err, options.abortSignal)) {
      return { kind: 'aborted', error: err };
    }
    return makeAttempt(deps, entry, err, start);
  }

  const reader = result.stream.getReader();
  const buffered: LanguageModelV4StreamPart[] = [];

  while (true) {
    let chunk: Awaited<ReturnType<typeof reader.read>>;
    try {
      chunk = await reader.read();
    } catch (err) {
      reader.releaseLock();
      if (isAbort(err, options.abortSignal)) {
        return { kind: 'aborted', error: err };
      }
      return makeAttempt(deps, entry, err, start);
    }

    // A provider can report the caller's abort without throwing: it closes the
    // stream, or it sends an error part. Both go through the same rule as a throw.
    if (chunk.done) {
      reader.releaseLock();
      // There is no error here to test by name, so only the first half of the
      // `isAbort` rule can apply: the caller's own signal is aborted.
      const signal = options.abortSignal;
      if (signal?.aborted === true) {
        return { kind: 'aborted', error: signal.reason };
      }
      return makeAttempt(deps, entry, new Error('stream ended before any content part'), start);
    }

    const part = chunk.value;

    if (part.type === 'error') {
      reader.releaseLock();
      if (isAbort(part.error, options.abortSignal)) {
        return { kind: 'aborted', error: part.error };
      }
      return makeAttempt(deps, entry, part.error, start);
    }

    if (isCommitPart(part)) {
      const wrapped = buildCommittedStream(buffered, part, reader);
      return {
        kind: 'committed',
        result: { ...result, stream: wrapped },
      };
    }

    buffered.push(part);
  }
}

function makeAttempt(deps: RouterDeps, entry: RegistryEntry, err: unknown, start: number): Outcome {
  const classification = classifyError(err);
  deps.health.mark(
    entry.id,
    classification.kind,
    deps.now(),
    classification.retryAfterMs !== undefined ? { retryAfterMs: classification.retryAfterMs } : undefined,
  );
  return {
    kind: 'attempt',
    attempt: {
      candidate: entry.id,
      error: err,
      classification,
      durationMs: deps.now() - start,
    },
  };
}

function buildCommittedStream(
  buffered: readonly LanguageModelV4StreamPart[],
  current: LanguageModelV4StreamPart,
  reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart>,
): ReadableStream<LanguageModelV4StreamPart> {
  const replay = [...buffered, current];
  let replayIdx = 0;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };

  return new ReadableStream({
    async pull(controller) {
      if (replayIdx < replay.length) {
        const item = replay[replayIdx++];
        if (item !== undefined) controller.enqueue(item);
        return;
      }
      try {
        const { value, done } = await reader.read();
        if (done) {
          controller.close();
          release();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
        release();
      }
    },
    // Cancel the upstream FIRST, then release. A released reader cannot cancel:
    // `reader.cancel()` rejects on it, and the provider stream keeps running.
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        release();
      }
    },
  });
}
