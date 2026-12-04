import type {
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import { type AttemptRecord, classifyError, isAbort, RouterError } from './errors';
import type { RegistryEntry } from './registry';
import { pickCandidates, type RouterDeps } from './router';

/**
 * True for a part that carries generated model output. The first such part commits
 * the stream to its candidate.
 *
 * This mirrors ai@7's `isOutputChunk`, the function that `ai/internal` exports,
 * written for V4 provider parts. There, text and reasoning deltas carry `text`.
 * Here, they carry `delta`. ai@7 stops its `timeout.firstChunkMs` timer only when
 * it sees an output chunk, so a part that is output for ai@7 must not wait in the
 * buffer. `tests/streaming.test.ts` pins the two rules together.
 *
 * A delta with an empty string is not output. Parts such as `text-start`,
 * `tool-input-start`, `custom`, `source`, `stream-start` and `response-metadata`
 * are not output.
 */
export function isCommitPart(part: LanguageModelV4StreamPart): boolean {
  switch (part.type) {
    case 'text-delta':
    case 'reasoning-delta':
    case 'tool-input-delta':
      return part.delta.length > 0;
    case 'file':
    case 'reasoning-file':
    case 'tool-call':
      return true;
    default:
      return false;
  }
}

type FinishReason = Extract<LanguageModelV4StreamPart, { type: 'finish' }>['finishReason'];

/**
 * A finish reason that says the candidate did not complete its answer. `interrupted`
 * means the provider stream ended without a completion signal. Every other reason is
 * a normal finish.
 */
function isFailedFinish(reason: FinishReason): boolean {
  return reason.unified === 'error' || reason.unified === 'interrupted';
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
      stopUpstream(reader, part.error);
      if (isAbort(part.error, options.abortSignal)) {
        return { kind: 'aborted', error: part.error };
      }
      return makeAttempt(deps, entry, part.error, start);
    }

    // A finish part that arrives before any output chunk decides the candidate.
    if (part.type === 'finish') {
      // The caller's abort wins over any finish, as it does when the stream closes.
      const signal = options.abortSignal;
      if (signal?.aborted === true) {
        stopUpstream(reader, signal.reason);
        return { kind: 'aborted', error: signal.reason };
      }
      if (isFailedFinish(part.finishReason)) {
        const { unified, raw } = part.finishReason;
        const failure = new Error(
          `stream finished with reason '${unified}' (raw: ${raw === undefined ? 'none' : `'${raw}'`}) before any output`,
        );
        stopUpstream(reader, failure);
        return makeAttempt(deps, entry, failure, start);
      }
    }

    // A normal finish with no output chunk is a complete answer (for example only
    // `custom` parts). It is delivered, not dropped.
    if (isCommitPart(part) || part.type === 'finish') {
      const wrapped = buildCommittedStream(buffered, part, reader);
      return {
        kind: 'committed',
        result: { ...result, stream: wrapped },
      };
    }

    buffered.push(part);
  }
}

/**
 * Tells the provider to stop a stream that the router gives up on, in case the
 * provider keeps it open. Cancel FIRST, then release: a released reader cannot
 * cancel. The cancel is not awaited, because a slow or failing cancel must not
 * delay or replace the outcome. Its rejection has no reader: the outcome already
 * carries the real failure.
 */
function stopUpstream(reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart>, reason: unknown): void {
  reader.cancel(reason).catch(() => undefined);
  reader.releaseLock();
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
