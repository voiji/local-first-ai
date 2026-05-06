import { Err, Ok, Result } from 'better-result';
import type { ClassifiedError, EmptyCandidatePoolError, RouterError } from './errors';

export { Err, Ok, Result };

/**
 * Project-wide error union for trust-zone Results. Covers every error that
 * can travel as a value through the pipeline. Anything else is a defect and
 * should be unrepresentable — not Result-wrapped.
 */
export type RouterErrorClass = ClassifiedError | EmptyCandidatePoolError | RouterError;

/** Default Result alias for pipeline stages. Carried by ./result for terseness. */
export type RouterResult<T> = Result<T, RouterErrorClass>;
