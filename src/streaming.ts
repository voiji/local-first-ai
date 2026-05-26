import type {
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
  LanguageModelV3StreamResult,
} from '@ai-sdk/provider';
import { type AttemptRecord, classifyError, RouterError } from './errors';
import type { RegistryEntry } from './registry';
import { pickCandidates, type RouterDeps } from './router';

const COMMITTING_TYPES: ReadonlySet<LanguageModelV3StreamPart['type']> = new Set(['text-delta', 'tool-call']);

export function isCommitPart(part: LanguageModelV3StreamPart): boolean {
  return COMMITTING_TYPES.has(part.type);
}

export async function streamWithFailover(
  deps: RouterDeps,
  options: LanguageModelV3CallOptions,
): Promise<LanguageModelV3StreamResult> {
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
  | { kind: 'committed'; result: LanguageModelV3StreamResult }
  | { kind: 'aborted'; error: unknown }
  | { kind: 'attempt'; attempt: AttemptRecord };

async function tryCandidate(
  deps: RouterDeps,
  entry: RegistryEntry,
  options: LanguageModelV3CallOptions,
): Promise<Outcome> {
  const start = deps.now();

  let result: LanguageModelV3StreamResult;
  try {
    result = await deps.resolveModel(entry).doStream(options);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { kind: 'aborted', error: err };
    }
    return makeAttempt(deps, entry, err, start);
  }

  const reader = result.stream.getReader();
  const buffered: LanguageModelV3StreamPart[] = [];

  while (true) {
    let chunk: Awaited<ReturnType<typeof reader.read>>;
    try {
      chunk = await reader.read();
    } catch (err) {
      reader.releaseLock();
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { kind: 'aborted', error: err };
      }
      return makeAttempt(deps, entry, err, start);
    }

    if (chunk.done) {
      reader.releaseLock();
      return makeAttempt(deps, entry, new Error('stream ended before any content part'), start);
    }

    const part = chunk.value;

    if (part.type === 'error') {
      reader.releaseLock();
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
  buffered: readonly LanguageModelV3StreamPart[],
  current: LanguageModelV3StreamPart,
  reader: ReadableStreamDefaultReader<LanguageModelV3StreamPart>,
): ReadableStream<LanguageModelV3StreamPart> {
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
    cancel(reason) {
      release();
      void reader.cancel(reason);
    },
  });
}
