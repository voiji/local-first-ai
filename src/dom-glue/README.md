# dom-glue

Type-safe wrappers over DOM globals. **Only** directory in `src/` where
type assertions (`as Foo`) are allowed.

## Rules

1. Every accessor returns `Result<T, ErrorTag>` from `better-result`.
2. New DOM thing needed? Add the accessor here. Don't cast at the call site.
3. Every accessor checks `typeof navigator === 'undefined'` first (Bun/SSR).
4. Keep this directory tiny — if it grows past ~200 lines, the abstraction
   has likely drifted; re-evaluate. (Current: ~150 lines covering GPU,
   navigator memory/UA/touch/concurrency/connection/locks, BroadcastChannel,
   sessionStorage, unhandledrejection.)

## Why a separate zone?

The TypeScript `Navigator` lib type intentionally underspecifies vendor
extensions (`navigator.gpu`, `deviceMemory`). Casting at every call site
would litter the codebase. Walling those casts into one tiny module:
- Makes the unsafe surface auditable in seconds.
- Lets a CI script ban casts everywhere else.
- Forces consumers to think in `Result`s, matching the rest of the codebase.
