# Lane remove-github (bd ai-router-xz9)

Tracer tier. Base: `b1afc09`. Branch `lane/remove-github`. `git log b1afc09..lane/remove-github` lists the commits.

The task: remove the `github` provider completely before 1.0. GitHub retired GitHub Models on July 30, 2026, with its catalog and its inference API (`https://docs.github.com/en/rest/models/catalog`). The listing URL `https://models.github.ai/catalog/models` answers 200 `text/plain` `OK`. The owner decided to remove the key and not to keep a key that throws a "retired" error. Nothing is published, so no user depends on the key.

## What changed

- Deleted: `src/adapters/github.ts`, `src/adapters/github-catalog.json` (an empty array), `tests/github-catalog.test.ts` and `tests/fixtures/github-models.json`. The fixture had no reader after the `extractGitHub` tests went.
- The key left every provider list. In `src/adapters/index.ts`, it left `CLOUD_ADAPTERS` and the exports. It left `CloudProviderName` in `src/adapters/types.ts` and `ProviderName` in `src/types/branded.ts`. It left the `Config` interface and `ConfigSchemaImpl` in `src/schemas.ts`, and `ResolvedConfig` in `src/config.ts`.
- `scripts/provider-probes.ts`: the `github` probe and `extractGitHub` are removed. `bun run verify-catalogs` asks 10 providers.
- `stryker.config.json`: `src/adapters/github.ts` left the mutation scope.
- Tests: the `extractGitHub` block of `tests/provider-probes.test.ts` is removed. The `github` entries of `tests/arbitraries.ts` and of the endpoint table in `tests/adapters-cloud.test.ts` are removed. That table must equal the set of adapters, so it now holds 10 keys. `tests/ladder.test.ts` groups `hyperbolic` and `sambanova` as the dropped hosts. `tests/ranking.test.ts` and `tests/provider-order.test.ts` used `github` only as a free provider, and now use `cerebras`. No assertion was removed that tests something other than the github provider.
- Docs: `CHANGELOG.md` has a breaking line for the removed key, and the provider count goes from 11 keys to 10. `README.md`, `docs/DESIGN.md`, `docs/LADDER.md`, `CLAUDE.md` and `examples/env.ts` no longer name the provider. `examples/env.ts` no longer reads `GITHUB_TOKEN`. `docs/DEPLOYMENT.md` did not name it.

## The behavior of a configuration that still passes `github`

`ConfigSchemaImpl.providers` is a Valibot `v.object`, which drops a key that it does not name. `resolveConfig` then reads only the names in `CLOUD_ADAPTERS`. So `github` gets what any unknown key gets today, and the lane added no special case:

- `{ providers: { github: 'k' } }` throws `NoProvidersError`. Before this lane it threw `EmptyCandidatePoolError` with `(enabled: github)`.
- `{ providers: { github: 'k', anthropic: 'sk-test' } }` resolves with `anthropic` alone, and every registry row is an `anthropic` row.

No test covered an unknown provider key, so the lane added these two cases to `tests/config.test.ts`. The first case tells the old behavior from the new one.

## Sentences about empty catalogs that were already wrong

The sentences that named the keys with no model said `cerebras` in `CHANGELOG.md` (two places), `README.md` (two places) and `docs/DESIGN.md` (two places). The Cerebras catalog holds 2 rows (`src/adapters/cerebras-catalog.json`), and `tests/ladder.test.ts` asserts that. The empty catalogs are `hyperbolic` and `sambanova`. These are the same sentences that named `github`, so the lane rewrote them to name `hyperbolic` and `sambanova`. The count in `CHANGELOG.md` is now "10 keys, 8 with models". `cerebras` also returns to the list of keys in `README.md`, which left it out.

## Provider lists: one fact in more than one place

The cloud provider ids are written by hand in eight places:

1. `CloudProviderName` in `src/adapters/types.ts`.
2. `ProviderName` in `src/types/branded.ts`, with the local engine ids.
3. The `Config['providers']` interface in `src/schemas.ts`.
4. `ConfigSchemaImpl.providers` in `src/schemas.ts`.
5. `ResolvedConfig['providers']` in `src/config.ts`.
6. `CLOUD_ADAPTERS` in `src/adapters/index.ts`.
7. `PROVIDER_PROBES` in `scripts/provider-probes.ts`.
8. `CLOUD_PROVIDERS` in `tests/arbitraries.ts`.

Some copies are tied. `_checkConfig` makes 3 and 4 equal at compile time. Each adapter `id` has the type `CloudProviderName`, so 6 can hold no name that 1 lacks. `tests/adapters-cloud.test.ts` makes its endpoint table equal to 6 at run time. The other copies are not tied. Nothing makes 1 equal to 4, so the schema can accept a key that no adapter serves. That is the state a removed adapter with a forgotten schema key leaves. Nothing makes 1 equal to the cloud part of 2, nothing makes 5 equal to 1, and nothing makes 7 and 8 equal to 6. This lane found every copy by hand.

## Verification

### `bun run ci`

Exit 0. `check-no-cast`, both typechecks and the build passed. `bun test tests/`: 1807 pass, 0 fail, across 91 files.

### `bun run verify-catalogs`

The lane has no `.env`. The run read the keys of the main checkout with `bun --env-file=<main checkout>/.env run scripts/verify-catalogs.ts`. Exit 0, and no key value is in the output:

```
OK    openrouter: 3 entries verified
OK    groq: 2 entries verified
OK    cerebras: 2 entries verified
OK    nvidia: 2 entries verified
OK    sambanova: 0 entries verified
OK    hyperbolic: 0 entries verified
OK    mistral: 2 entries verified
OK    google: 4 entries verified
OK    anthropic: 4 entries verified
OK    openai: 4 entries verified

All catalogs match upstream (or verification deferred to env-keyed providers).
```

### The `grep -rniw github` check of the brief

These hits remain, and none of them is the provider:

- `tests/config.test.ts:24`, `:27` and `:31`: the new unknown-key test. It passes `github` on purpose.
- `tests/provider-probes.test.ts:210`: a comment that says where the non-JSON answer of the test came from. The test checks how the probe reports a body that is not JSON, and it does not use the provider.
- `CHANGELOG.md:18` and `:20`, `docs/LADDER.md:103`: the sentences that say the key is removed and why.
- `scripts/gates.sh:86` and `CLAUDE.md:91`: links to the beads repository on github.com.
- `scripts/mutation-baseline.json:10`: the baseline of `src/adapters/github.ts`. The brief says that the merger edits this file on main.

A search without `-w` (for `githubAdapter`, `extractGitHub` and `GITHUB_TOKEN`) finds nothing in `src/`, `tests/` and `examples/`. `.beads/config.yaml:72` names `GITHUB_TOKEN` for the beads sync, which is not the provider.

### Gate set and browser sweep

`bash scripts/e2e-full.sh` ran on a clean tree at `df10610` and wrote the e2e stamp: 6 passed, 0 failed, 8 skipped. An earlier run at `cf8c50e` found the same counts, but it wrote no stamp, because this report was not committed yet. The paths under `docs/` are outside `scripts/lib/browser-reach.mjs`, so a later commit of this report does not make the stamp stale.

`bun run gates` exits 1 at `mutation-score`, as the brief expected, and writes no stamp. The rows of the run on the working tree of this report:

```
dedupe-check      ok
biome-check       ok
slop-check        ok
no-cast           ok
ci-skips          ok
e2e-discovery     ok
e2e-freshness     ok
red-arms          skip  (no oracle claims a red arm)
hook-receipts     ok
board-sync        ok
parked-items      ok
review-undone     ok
lane-pending      ok
breakpoints       skip  (0 width media features)
mirrors           skip  (0 @mirrors annotations)
test-clones       skip  (0 duplicate test declarations)
type-laundering   ok
baseline-commits  ok
temp-dirs         ok
mutation-score    FAIL  (exit 1)
```

That is 15 ok, 4 skip and 1 FAIL of the 23 names in `NAMES` of `scripts/gates.sh`. The set stops at the first failure, so `type-check`, `test` and `build` did not run in it. `bun run ci` ran the same three checks at `cf8c50e` and passed, and no file under `src/` or `tests/` changed after that commit.

`mutation-score` fails for two reasons. The mutation report `reports/mutation/stamp.json` does not exist in the lane, and six files of the mutation scope changed since the baseline commit `ec55f27`: `src/adapters/index.ts`, `src/adapters/openai-compatible.ts`, `src/config.ts`, `src/schemas.ts`, `src/types/branded.ts` and `stryker.config.json`. The lane did not run `bun run mutation`, because the brief gives `scripts/mutation-baseline.json` to the merger on main.

## Deviations from the brief

- `.drift-referents.json` is outside the file allowlist, and commit `78f664e` changes two lines of it. The pre-commit hook runs `tests/drift-referents.test.ts`, and it refused every commit without them. The historical report `docs/lanes/catalogs.md:199` names `src/adapters/github.ts`, and the brief forbids an edit there. The lane added an `allowedPaths` entry with a reason, as the entry for `src/probes/cache.ts` does. The allowed symbol `agentsV2` had one reader, a comment in the removed `extractGitHub` tests, and an allowlist entry that matches nothing fails the test. The lane removed it.
- `src/adapters/openai-compatible.ts` is outside the file allowlist. Its header named "GitHub Models" among the providers of the factory, and the grep check of the brief over `src/` allows no provider mention. Commit `cf8c50e` removes the two words and holds nothing else, so the merger can drop it.
- The brief names `src/config.ts` for the `github` key. The key was in the `ResolvedConfig` type there, and the lane removed it. The schema itself is in `src/schemas.ts`.
- The lane rewrote six sentences that said `cerebras` has no model. That fact was already false before this lane. The sentences are the ones that named `github`, so a rewrite that keeps the `cerebras` claim leaves a false sentence.

## Left undone

- An unknown key in `providers` is dropped with no error and no warning. A configuration with `github` beside another key loses that key with no sign, and so does a misspelled key such as `antrhopic`. That conflicts with "no silent loss". The brief said to keep the behavior of today. -> dismissed: owed under ## Board changes owed (docs/lanes/remove-github.md)
- The cloud provider ids are written in eight places, and only some copies are tied (see "Provider lists: one fact in more than one place"). -> dismissed: owed under ## Board changes owed (docs/lanes/remove-github.md)
- `scripts/mutation-baseline.json` still holds `src/adapters/github.ts`. -> dismissed: the brief gives this file to the merger on main, and the merge removes the entry

## Board changes owed

- Close row `ai-router-xz9` after the merge. The `github` provider is removed.
- New row: an unknown key in `providers` is dropped with no error. Default: the key is dropped, as today. Cost: a misspelled or retired key gives a router with one provider fewer, and nothing tells the caller. If it was the only key, the router throws `NoProvidersError`, and that error does not name the key. Condition: `human`. The owner decides whether `resolveConfig` refuses an unknown key with `InvalidProviderConfigError` before 1.0.
- New row: the cloud provider ids are written in eight places, and nothing ties `CloudProviderName` to `ConfigSchemaImpl.providers`, to `ResolvedConfig['providers']`, to `ProviderName` or to `PROVIDER_PROBES`. Default: the copies stay. Cost: a removed or added provider can leave a schema key that no adapter serves, and only a person who searches finds it. Condition: `human`.
