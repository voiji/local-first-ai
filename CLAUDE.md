# local-first-ai

Routing library producing a Vercel AI SDK `LanguageModelV4` that picks the best available model from configured cloud providers + local browser inference. Built on `ai@^7` / `@ai-sdk/provider@^4`.

## Read these first

1. **`AGENTS.md`** — five-rule code policy (no casts outside dom-glue, parse-don't-validate, Result-typed pipeline, branded IDs, dom-glue for DOM globals). CI enforces.
2. **`docs/DESIGN.md`** — locked architecture (Vercel AI SDK shape, structural-vs-editorial split, capability inference, eligibility/policy/ranking pipeline). Source of truth for design questions.
3. **`docs/LADDER.md`**: the model ladder. How the catalogs are kept by hand, what `qualitySource` means, how to add or change a model, and how the `minLocalQuality` floor relates to the ladder.
4. **`docs/DEPLOYMENT.md`** — server-only / client-local / proxy patterns and how to keep API keys off the browser.
5. **`.archive/`** — historical planning artifacts (slice/phase build logs, session lessons, extraction plans). Reference only; not maintained.

## Current state

All CI green. The target is 1.0.0, the first public release as `local-first-ai`. `CHANGELOG.md` describes the surface.

Text generation is the priority of this release. `examples/quickstart.ts` is the reference for the developer experience: the cloud answers first, a local model downloads in the background, and later answers come from the device. Vision and tool-calling routing exist and are not the focus.

The catalogs (`src/adapters/*-catalog.json`) are kept by hand. Every catalog `quality` states its source in `qualitySource` (`'published'`, `'estimated'` or `'tier'`). Every local row is `'published'` (an MMLU-Pro score), every cloud row is `'tier'` (0.9, 0.7 or 0.5), and the built-in Prompt API row is `'estimated'`. `minLocalQuality` is the floor between local models and the cloud, and its default is 0.5.

The owner approved the ladder and the default floor. Both were applied on 2026-12-05, and `docs/LADDER.md` holds them. These things are still open:

- `bun run verify-catalogs` ran with provider keys on 2026-12-08. Every cloud id is verified. The tools and vision of most cloud rows are not verified. `docs/LADDER.md` says what the check covered.
- The Qwen3.5 scores are vendor numbers.
- The built-in Prompt API row (Gemini Nano) has quality 0.67 since 2026-12-09. The number maps an MMLU-Pro run of 280 questions through two calibration models (`docs/lanes/nano-eval.md`). It stays `'estimated'`. It is above the floor. So Chrome with the built-in model on the device answers with it. With a cloud key, the router warms it up when the router is made, and the cloud answers until the warm-up ends (`docs/lanes/nano-warm.md`, since 2026-12-10). With no cloud key, or with `prep: 'off'`, the first call waits for it.
- Since 2026-12-10 the router counts the built-in model only when `LanguageModel.availability()` answers `available`. In `downloadable` or `downloading` the cloud answers, and the router does not start the download. The number 0.67 is for Google Chrome only: the catalog row holds 0.4, and a router gives the row 0.67 only when the probe identifies Google Chrome (`browserBrand: 'chrome'`). A built-in model that goes away after the probe is tried by one call, and then the router asks Chrome again before each call until the model is back. A prompt above the context window of a local row skips the row. A background download runs only for a model that, once cached, ranks above the model that answers now: where Nano answers, nothing downloads with the defaults. `docs/lanes/ladder-nano.md` has the details.
- `webllm/Qwen3.5-2B-q4f16_1-MLC` is the smallest WebLLM model at or above the floor. Its peak memory (5935 MB) is measured in Chrome 158 on one machine. The measurement used web-llm 0.2.83 and its `v0_2_83` model libraries. The lockfile now holds 0.2.89, which loads `v0_2_87`, and the peak was not measured again. `docs/lanes/webllm-bundle.md` owes a board row: measure the peaks of Qwen3.5 0.8B and 2B again with web-llm 0.2.89. Since 2026-12-10 `peakMemoryMB` includes the load spike, and 5935 is the highest sample of the load (`docs/LADDER.md`, "What `peakMemoryMB` covers"). Nobody measured the load of an extrapolated row. It loads on a device that reports 16 GB or more. A device that reports 8 GB stays on the cloud for 1.0 (the owner's decision of 2026-12-09). Chrome with its built-in model is the exception.
- `webllm/Qwen3.5-0.8B-q4f16_1-MLC` has a measured peak of 2884 MB (`docs/lanes/measure-peak.md`). That measurement also used web-llm 0.2.83, and nobody measured it again with 0.2.89. Its quality (0.3) is below the floor.
- The Qwen3.5 builds think by default. The WebLLM adapter turns thinking off for them (`src/adapters/webllm-thinking.ts`).

The catalogs of `hyperbolic` and `sambanova` are empty. `bun run verify-local-catalogs` exits with code 1 today. `docs/LADDER.md` gives the reason.

## Catalog checks (when registry data ages)

```sh
bun run verify-catalogs                      # cloud catalogs against each provider's /models listing (needs provider API keys)
bun run verify-local-catalogs                # local catalogs: MLC prebuilt list, HF repos and dtype files, memory fields, builds the catalog lacks
bun test tests/examples-model-ids.test.ts     # every model id in examples/ and README.md is in a catalog
bun run ci                                   # lint + tsc + tsc of examples/ + tests + build + check:bundlers (esbuild and Vite bundle examples/bundlers/webllm)
```

Both `verify` scripts print and write no file. A person edits the catalog.

Full notes in `docs/LADDER.md`.

## Project conventions (quick reference)

- **Bun** runtime; `bun test`, `bun run lint`, `bun run typecheck`, `bun run ci`.
- **biome** for lint/format; **tsgo** (`@typescript/native-preview`) for typecheck; **tsup** for build.
- **better-result** for `Result<T, E>` (lowercase factories on `Result` namespace; `match({ ok, err })`; field access `.value`/`.error`).
- **Valibot** for boundary parsing (Config, JSON files). Heuristic field reads on unstructured throws use one narrow `v.looseObject({ field: schema })` per field with `v.is` (see `httpStatus` in `src/errors.ts`).
- **Branded `ModelId`** via `modelId()` (Result-returning) or `modelIdOrThrow()` (compile-time-trusted).
- **Three commits per logical chunk; frequent and revertable.** Don't squash.

## Process expectations (from SESSION_1 lessons)

- Read `node_modules/<lib>/dist/*.d.ts` before writing tests against a new library — assumed-vs-actual API drift was the #1 plan-bug source last session.
- Use `expect(fn).toThrow(ErrorClass)`, NOT `toThrow('ErrorName')`. Bun matches strings against `.message`.
- When dispatching subagents, include an explicit per-file allowlist: "Files you may modify: X, Y. Anything else MUST be reported, not committed." Two implementers expanded scope without asking last session.
- Edit the plan file FIRST when reality diverges; quote it from dispatches.

## Gitignored

- `docs/superpowers/` — in-progress design specs and plans.
- `docs/patterns/` — auto-generated pattern essays from a background extension (stored at `~/my-dev/learnings/`).

## Don't

- Add casts outside `src/dom-glue/**` and `src/types/branded.ts`. CI script `scripts/check-no-cast.ts` enforces.
- Add `// @ts-expect-error` / `// biome-ignore` to bypass rules. If a rule blocks you, change the rule deliberately or rethink the approach.
- Modify `src/errors.ts` error class messages to make tests pass. Use `toThrow(Class)` instead.


<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:1105d646 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->

<!-- repo-gates:process -->
## Process tiers — tracer vs arc

Ceremony must match scale. Classify BEFORE starting any feature:

- **Tracer** (days-scale; recomposition of shipped seams; no new engine physics):
  1. ONE hardened spec pass — write the spec already-reviewed (fold the adversarial
     pass in while writing; no present → write → re-review cycle). It still lands in
     the repository, beside the module it specifies.
  2. **Seam-scan before planning — never skip.** Read the actual seams the feature
     touches and record surprises in the plan header. Highest value per minute of
     anything in this list; it is what catches the blocker that invalidates the plan.
  3. Plan = task list with exact files + interface blocks + test INTENT only. No
     step-level code listings: executors are competent agents who re-read seams anyway.
  4. The per-task reviewer is the remaining quality gate.
- **Arc** (multi-week; new physics; touches cross-cutting invariants): full ceremony —
  brainstorm, spec + self-review + a review gate, full plan granularity, per-task
  adversarial review.

Invariant in BOTH tiers: seam-scan, verification against observed output, honest
degradation, durable spec artifact. The tiers trim ceremony, never evidence.

## Delivery loop

Run this loop for every substantive change; scale ceremony to the tier above.

1. **Classify the tier** before touching anything.
2. **Brainstorm** before creative work. Surface only GENUINE design forks, recommended
   option first; never ask "shall I proceed?".
3. **Seam-scan before planning** — read the real seams, record surprises in the plan
   header, resolve load-bearing unknowns in code before task 1.
4. **Plan** = exact files + interface blocks + test INTENT. Keep a durable progress
   ledger in a file; it survives a context compaction, and on resume it and `git log`
   are trusted over recollection.
5. **Execute task by task**: a fresh implementer per task (the cheapest model that
   fits), then a per-task ADVERSARIAL review (spec and quality), then a fix loop until
   clean. Hand briefs, reports and diffs over as FILES, not pasted context.
6. **Final whole-branch review** by the most capable reviewer, for the cross-task and
   invariant view.
7. **PR loop**: push → watch CI and chase every red → handle review comments (verify
   each: real → fix, else dismiss with the evidence, and reply) → merge LOCALLY (below)
   → push → check out main, pull, delete the branch
   → `scripts/lane.sh prune --yes` (removes every lane worktree whose branch is merged;
   a dry run without `--yes`)
   → update memory.

## Values are ACCEPTANCE CRITERIA, not aspirations

Reviewers reject violations:

- **honest degradation** — a path that cannot do the job says so; it does not guess.
- **no silent loss** — every discard is either impossible by construction or loud.
- **never guess before an irreversible op** — drop, never corrupt.
- **verify with observed output, not bounds** — owed verification == not done.
- **behavior-preserving refactors prove via UNCHANGED oracles** — never weaken an
  oracle to make it pass.
- **type honesty** — no `as unknown as` laundering; parse-validate-guard at trust
  boundaries, declare at producers. Lint-enforced; disables need written justification.

## Principles (for judgment calls)

- Fewer, deeper modules — don't split unless forced.
- Make invalid states unrepresentable — prefer types over runtime checks.
- Every commit should leave the codebase better, not just "working."

## Verification

A green test suite that mocks the renderer, the store, or the network has not
verified the feature — it has verified the mock. The real check drives trusted input
and asserts user-visible output. Before a pass is believed, reported or merged on,
`/earn-the-green` audits whether it was earned.

If verification must be deferred, write a line that begins with two asterisks and
then `VERIFY-OWED`, naming what is owed. Resolve it by performing the verification,
then delete the line or change the token to `VERIFY-DONE`.
`.claude/hooks/block-owed-verification.sh` refuses an agent's `git merge` or
`git push` while a tracked doc carries an active marker.

## The gate set

```sh
bun run gates        # runs the gate set, stamps the commit
git push             # pre-push confirms the stamp names HEAD
```

**What the gate set is, is `NAMES` in `scripts/gates.sh`, and that is the only place
it is written down.** A hand-copied list here would go stale the moment a gate lands.
Run `bun run gates`; it prints every row.

The gates are a COMMAND, not a hook, because git resolves remote refs before it
invokes `pre-push` — a long hook leaves that connection idle and the push dies of
SIGPIPE with every command green and git printing nothing.
The `pre-push` hook is a millisecond stamp check that fails closed. Escape hatch is
git's own `git push --no-verify`.
Where bd owns the git hooks and `bd` is not on PATH,
bd's shims run nothing, `pre-push` included: the hooks and `bun run gates` then warn on stderr
and suggest installing bd, and a push with no stamp is not refused there. The warning does
not block. CI is the backstop, and so is the hook-receipts gate where this repository has it.

**What the gate set does and does not cover in the browser.** The `e2e-freshness`
row fails unless a full Playwright sweep (`bash scripts/e2e-full.sh`, the only writer
of the e2e stamp) was recorded against this worktree at a commit after which nothing
the browser can reach has changed, with no more failures than
`scripts/e2e-baseline.json` allows. It runs no browser itself and asserts nothing
about the app: a green row says a sweep happened and what it found, and only for the
paths in `scripts/lib/browser-reach.mjs`.

## Merge locally. Never use the host's "Merge pull request" button

Squash- and rebase-merge included — all three are created **server-side**, so no
local git process ever sees that tree: `pre-merge-commit` never runs, and nobody's
gate run ever covers it. Two branches can each add one far-apart entry that
individually passes and together forms a duplicate; git auto-merges them with no
conflict and nothing checks the result until CI goes red on the default branch.

```sh
git checkout main && git pull   # then, from main:
git merge --no-ff <branch>      # a local merge: a pre-merge-commit hook sees the MERGED tree
node scripts/board-sync.mjs --write   # after applying the branch's board changes with bd
bun run gates                   # the stamp names HEAD, so this covers the merge commit
git push
```

This is stronger than branch protection plus a required check, which would only run
the CI lane. A fast-forward merge invokes no hook, which is safe by construction: it
lands a commit that already passed its own commit-time hooks.

## Open work — read before picking up anything new

The LIVE BOARD is `bd`, not a file: one issue per open row, labelled `board`, its four
cells in the issue's `board.*` metadata. The gates read it through the tracked
snapshot `docs/board.jsonl` (`node scripts/board-sync.mjs --write` writes it; the
`board-sync` gate compares it with `bd`). `docs/PARKED.md` says how a row is written
and who writes it (its section "Board writes happen on the main branch only").
Every open row owes four cells: what it is, the default on silence, the cost if that
default is wrong, and a condition from `docs/PARKED.md`.

The `parked-items` gate prints the board's size and is DOWN-ONLY BY DEFAULT, **not by
law**: `node scripts/check-parked-items.mjs --write --raise-baseline` raises it, loudly,
with the reason written into `scripts/board-baseline.json`. A board that may never
grow is a board where recording a defect costs more than dismissing it. So if you
measure a defect, board it, raising the baseline with a written reason if that is what
it takes. `check-review-undone` refuses a `-> dismissed:` whose reason rests on the
board being down-only, full or at its ceiling; the rule is written once, in
`scripts/check-review-undone.mjs`'s `BOARD-CAPACITY` section, and is not restated here.

**A deferral must name a CONDITION, never a plan.** "Delete this when branch X lands"
is unverifiable and rots; "when this lint rule stops firing on this file" is checkable
today. `docs/PARKED.md` lists the checkable forms, the gate refuses anything else at
authoring time, and `/park-with-a-condition` is the audit.
`node scripts/check-parked-items.mjs --list-unconditioned` names any open row that has
no condition.

`docs/reviews/` holds review reports, whose "left undone" sections are the richest
source of flagged-but-unboarded work; `check-review-undone` refuses a merge while a
report names an item the board does not carry. A report left in a session scratchpad
is enforceable by nothing.

## Parallel lanes (when given several independent tasks)

**Default execution is a background subagent, not inline — even for a single task.**
An inline run blocks the owner. Inline only for quick reads and small single-file
fixes, and say so when going inline. When the work splits into independent pieces,
run them as LANES. Read `LANES.md` first; it is the standing policy.

1. **Classify and group** the tasks by subsystem, then create a lane per group:
   `scripts/lane.sh new <lane>` (a worktree, its own `node_modules`, a reserved port).
   Never share `node_modules` between lanes: it is per-checkout.
2. **Dispatch a fresh subagent per task**, briefed with the lane's directory, its
   `E2E_PORT`, the tier rules above, and the values. Lanes default-and-proceed and log
   their assumptions in their `docs/lanes/` report rather than asking; they stop only
   for destructive or irreversible actions, licensing or product decisions, and real
   scope changes.
3. **Own the e2e queue.** Browser runs go ONE at a time through `scripts/e2e-lease.sh`;
   concurrent runs starve each other into uniform false failures.
   **Run the full sweep after EVERY merge**, not once at the end: the per-merge
   type-check and unit suite cannot see a browser, and a sweep deferred to the end
   finds every lane's regression at once, with no way to say whose.
4. **Keep open work current.**
   Open work is `bd` board rows, and what waits on the owner is rows labelled
   `needs-human`, each carrying the default on silence and the cost of that default
   being wrong; `docs/PARKED.md` says who writes them.
   That list is what keeps the owner unblocked; use it instead of stopping to ask.
   Lane states are `scripts/lane.sh list`.

Honest limit: a lane is a worktree plus a series of subagent dispatches, not a daemon.
Subagents run in the background and report; there is no per-lane loop unless one is
scheduled deliberately.

## Autonomy

Operate autonomously; proceed on reversible in-scope work. Stop only for genuine
consequential forks, destructive actions, or real scope changes — and when a task
turns out bigger than framed, surface it as a fork rather than silently expanding.

**Reflection cadence:** run `/latent-affordances` periodically, then work its ordered
goals in order; persist the reflection to the repository (dated, commit-anchored) and
the diff between its two passes to memory. Before copying logic, `/one-fact-one-place`.

## Session completion

1. **Record remaining work** as `bd` board rows, each with a condition, never only in
   the chat.
2. **Run the gate set** if code changed, and report its verdict as the run's own
   counts, with the denominator.
3. **Hand off**: what changed, how it was verified, what is still open, and any step
   that was blocked, with the exact command and its error. Commit and push only with
   the authority to.
<!-- /repo-gates:process -->

## This project

- What it is: a routing library that produces a Vercel AI SDK `LanguageModelV4`, which picks the best available model from cloud providers and local browser inference.
- Dev server: `bun run playwright/serve.ts` (the Playwright fixture server), port 3334 (`DEFAULT_PORT` in `scripts/app-identity.mjs`, or `E2E_PORT`).
- Review and lane reports: `docs/reviews/` and `docs/lanes/`. The review-undone and lane-pending gates read them.
- Memory: facts go to `bd remember` / `bd recall`. The Claude Code MEMORY.md is a pointer index and holds none.
- Browser sweep: `bash scripts/e2e-full.sh`. Playwright's `webServer.command` builds the browser bundle (`playwright-dist/local-first-ai.js`) and then starts the fixture server, so every sweep tests the current `src/`.
