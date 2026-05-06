import { Err, Ok, Result } from 'better-result';
import type { EmptyCandidatePoolError, RouterError } from './errors';

export { Err, Ok, Result };

/**
 * TEMP shim — T7 will replace this with the real `ClassifiedError` import
 * from `./errors`. The shape is intentionally compatible so consumers don't
 * need code changes when the swap happens.
 */
type ClassifiedError = { kind: string; cause: unknown };

/**
 * Project-wide error union for trust-zone Results. Covers every error that
 * can travel as a value through the pipeline. Anything else is a defect and
 * should be unrepresentable — not Result-wrapped.
 */
export type RouterErrorClass = ClassifiedError | EmptyCandidatePoolError | RouterError;

/** Default Result alias for pipeline stages. Carried by ./result for terseness. */
export type RouterResult<T> = Result<T, RouterErrorClass>;
