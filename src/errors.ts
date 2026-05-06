export type ErrorClass =
  | 'auth'
  | 'network'
  | 'rate-limit'
  | 'capability'
  | 'resource'
  | 'permission'
  | 'timeout'
  | 'other';

export interface AttemptRecord {
  candidate: string;
  error: unknown;
  classification: ErrorClass;
  durationMs: number;
}

export class RouterError extends Error {
  constructor(
    public attempts: AttemptRecord[],
    public reason: 'all-exhausted' | 'no-eligible-candidates',
  ) {
    super(`smart-llm: ${reason} (${attempts.length} attempts)`);
    this.name = 'RouterError';
  }
}

export class NoProvidersError extends Error {
  constructor() {
    super('smart-llm: no providers configured or no candidates derivable');
    this.name = 'NoProvidersError';
  }
}

export class InvalidProviderConfigError extends Error {
  constructor(provider: string, message: string) {
    super(`smart-llm: invalid config for provider '${provider}': ${message}`);
    this.name = 'InvalidProviderConfigError';
  }
}

export class MissingPinnedModelError extends Error {
  constructor(public id: string) {
    super(`smart-llm: pinned model '${id}' not served by any configured provider`);
    this.name = 'MissingPinnedModelError';
  }
}

export class EmptyCandidatePoolError extends Error {
  constructor(public reason: string) {
    super(`smart-llm: candidate pool is empty after filtering — ${reason}`);
    this.name = 'EmptyCandidatePoolError';
  }
}

/** Extracts a numeric HTTP status code from a thrown error without type casts. */
function httpStatus(err: Error): number | undefined {
  const obj: object = err;
  const direct = 'status' in obj ? obj.status : undefined;
  if (typeof direct === 'number') return direct;
  const resp = 'response' in obj ? obj.response : undefined;
  if (resp !== null && typeof resp === 'object' && resp !== undefined) {
    const nested = 'status' in resp ? resp.status : undefined;
    if (typeof nested === 'number') return nested;
  }
  return undefined;
}

/**
 * Maps a thrown provider error to an ErrorClass. Conservative: anything
 * unrecognized falls through to 'other' rather than guessing.
 *
 * Note: Hour 2.5 will reshape the return to a `ClassifiedError` discriminated
 * union, replacing this string-only API. Tests update in lockstep.
 */
export function classifyError(err: unknown): ErrorClass {
  if (err instanceof DOMException && err.name === 'AbortError') return 'other';
  if (!(err instanceof Error)) return 'other';

  const msg = err.message.toLowerCase();
  const status = httpStatus(err);

  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate-limit';
  if (status !== undefined && status >= 500) return 'network';
  if (msg.includes('timeout') || msg.includes('timed out')) return 'timeout';
  if (msg.includes('rate limit') || msg.includes('quota')) return 'rate-limit';
  if (msg.includes('unauthorized') || msg.includes('forbidden')) return 'auth';
  return 'other';
}
