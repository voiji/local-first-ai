export type ErrorClass =
  | 'auth'
  | 'network'
  | 'rate-limit'
  | 'capability'
  | 'resource'
  | 'permission'
  | 'timeout'
  | 'other';

export interface ClassifiedError {
  readonly kind: ErrorClass;
  readonly cause: unknown;
  readonly status?: number;
}

export interface AttemptRecord {
  candidate: string;
  error: unknown;
  classification: ClassifiedError;
  durationMs: number;
}

export class RouterError extends Error {
  constructor(
    public attempts: AttemptRecord[],
    public reason: 'all-exhausted' | 'no-eligible-candidates',
  ) {
    const lastError = attempts.length > 0 ? attempts[attempts.length - 1]?.error : undefined;
    super(
      `smart-llm: ${reason} (${attempts.length} attempts)`,
      lastError !== undefined ? { cause: lastError } : undefined,
    );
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

/**
 * Extracts a numeric HTTP status from a thrown error without type casts.
 * Lookup order: `.status` (generic SDKs) → `.statusCode` (ai-sdk V3
 * APICallError) → `.response.status` (axios-shaped).
 */
function httpStatus(err: Error): number | undefined {
  const obj: object = err;
  const direct = 'status' in obj ? obj.status : undefined;
  if (typeof direct === 'number') return direct;
  const aiSdk = 'statusCode' in obj ? obj.statusCode : undefined;
  if (typeof aiSdk === 'number') return aiSdk;
  const resp = 'response' in obj ? obj.response : undefined;
  if (resp !== null && typeof resp === 'object') {
    const nested = 'status' in resp ? resp.status : undefined;
    if (typeof nested === 'number') return nested;
  }
  return undefined;
}

/**
 * Maps a thrown provider error to a ClassifiedError. Total function: any
 * input — including non-Errors — returns a value rather than throwing.
 *
 * Heuristic precedence:
 *   1. AbortError → 'other' (caller-driven cancellation)
 *   2. Status code (.status, .statusCode, .response.status) → 'auth'/'rate-limit'/'network'
 *   3. Message substring → 'timeout'/'rate-limit'/'auth'
 *   4. Fallback → 'other'
 */
export function classifyError(err: unknown): ClassifiedError {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return { kind: 'other', cause: err };
  }
  if (!(err instanceof Error)) {
    return { kind: 'other', cause: err };
  }

  const status = httpStatus(err);
  const msg = err.message.toLowerCase();

  // Status-driven paths set `status` on the returned shape because the
  // classification *was driven by* that status. Message-driven paths omit
  // `status` even when one is present — a 200-OK with message 'timeout'
  // shouldn't carry a misleading `status: 200` next to `kind: 'timeout'`.
  if (status === 401 || status === 403) return { kind: 'auth', cause: err, status };
  if (status === 429) return { kind: 'rate-limit', cause: err, status };
  if (status !== undefined && status >= 500) return { kind: 'network', cause: err, status };
  if (msg.includes('timeout') || msg.includes('timed out')) return { kind: 'timeout', cause: err };
  if (msg.includes('rate limit') || msg.includes('quota')) return { kind: 'rate-limit', cause: err };
  if (msg.includes('unauthorized') || msg.includes('forbidden')) return { kind: 'auth', cause: err };
  return { kind: 'other', cause: err };
}
