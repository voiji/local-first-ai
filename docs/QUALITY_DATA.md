# Quality data — sources, refresh, provenance

How the bundled `quality` numbers on every catalog entry get sourced, refreshed, and surfaced. Operational doc for maintainers; consumers don't read this — they read README and DESIGN.md.

## Sources

Three sources, in priority order for the composite `quality` derivation:

| Source | Field | Coverage | Status |
|---|---|---|---|
| Artificial Analysis Intelligence Index | `aaIntelligence` | Cross-provider; frontier cloud + popular OSS down to ~1B | Wired (needs `AA_API_KEY`) |
| HuggingFace Open LLM Leaderboard v2 | `hfAverage` + `hfBenchmarks.{ifeval,bbh,math,gpqa,musr,mmluPro}` | OSS instruction-tuned; misses cloud frontier | Wired (free, public) |
| LMSYS Arena ELO | `arenaElo` | Cloud + popular OSS, preference signal | **Stubbed** — see [Arena reactivation](#arena-reactivation) |

## Composite derivation

The library ranks by a single composite `quality` field per entry. Derivation runs at refresh time (in `scripts/refresh-benchmarks.ts`) and is also encoded in the same script's exported `compositeFrom()` function. Spec:

```
priority:
  1. aaIntelligence present     → quality = aaIntelligence,
                                  qualitySource = 'aa'
  2. hfAverage + arenaElo both  → quality = 0.6 * hfNorm + 0.4 * arenaNorm,
                                  qualitySource = 'hf-blend'
  3. hfAverage only             → quality = hfNorm * 0.95,
                                  qualitySource = 'hf-blend'   (-5% confidence)
  4. arenaElo only              → quality = arenaNorm * 0.9,
                                  qualitySource = 'hf-blend'   (-10% confidence)
  5. no sources                 → preserve existing editorial entry,
                                  qualitySource = 'editorial'
```

Normalization:
- `hfNorm = min(1, hfAverage / 50)` — HF v2 Average ⬆️ effectively tops at ~50/100.
- `arenaNorm = clamp01((arenaElo - 800) / 700)` — Arena ELO in practice runs 800–1500.
- `aaIntelligence` is already in [0, 1] (we normalize on fetch from AA's 0–100 scale).

The confidence penalties (`-5%`, `-10%`) reflect single-source calibration weakness vs. a multi-source composite. AA is calibrated cross-provider; HF alone biases toward open-weight benchmarks; Arena alone is preference-based and weaker than benchmark accuracy.

## Provenance — `qualitySource`

Every `RegistryEntry` carries a `qualitySource: 'aa' | 'hf-blend' | 'editorial' | 'unknown'` field. Consumers can read it from a `quality` function to react to provenance:

```ts
quality: (entry) => entry.qualitySource === 'unknown' ? null : null
```

- `'aa'` — Artificial Analysis Intelligence Index. Most cloud + ≥1B open-weight entries.
- `'hf-blend'` — HuggingFace Open LLM Leaderboard v2 composite. Open-weight fallback.
- `'editorial'` — Hand-curated literal. **Reserved for provider-hosting facts no benchmark can know.** The v1 library ships with zero such entries — every quality value is benchmark-derived.
- `'unknown'` — Sentinel for entries no benchmark covers (e.g. brand-new models, niche specialty variants). Quality is 0; the entry is reachable via `pin` and overrideable via `Config.quality`, but the library does not pretend to rank it.

Stability: adding a new source value is a minor-version change; renaming or removing an existing value is major. See DESIGN.md§Public-API stability.

## Derived non-quality fields

Beyond `quality`, several catalog fields are derived from AA measurements where possible (single source-of-truth applied uniformly, instead of per-model maintainer flagging):

- **`costTier`** — From AA's `pricing.price_1m_blended_3_to_1` (USD/1M tokens, 3:1 input:output blend) via bands: `< $0.50 = free`, `< $2 = low`, `< $8 = medium`, `≥ $8 = high`. Provider-hosting facts in include.json override (e.g. GitHub Models is free for devs regardless of the underlying model's typical price).
- **`frontier`** — Derived from `costTier === 'high'`. Single uniform rule replaces per-model hand-flagging.
- **`typicalFirstTokenMs`** — From AA's `median_time_to_first_token_seconds × 1000`, capped at 5,000 ms. Values above the cap (reasoning-mode models include thinking time in AA's median) fall back to the include literal or default 1,000.

Band thresholds and the cap are editorial choices but applied uniformly, documented in one place (`scripts/catalog-resolve.ts`), and observable in the source — better than per-model judgment scattered across 11 include.json files.

## Refresh workflow

Manual on release, not on CI (the AA endpoint may rate-limit and CI shouldn't burn the daily 1000-request budget).

```sh
# Set AA key (optional — script gracefully skips if absent).
export AA_API_KEY='ak-…'

# Preview the refresh; prints what would change without writing.
bun run scripts/refresh-benchmarks.ts --dry-run

# Live refresh — rewrites src/registry/benchmarks.json.
bun run scripts/refresh-benchmarks.ts

# Verify provenance.
bun test tests/quality-source.test.ts
bun run ci
```

The script logs a one-line provenance summary at the end:

```
Provenance: aa=5  hf-blend=2  editorial=1
```

If a model that was previously `hf-blend` becomes `aa` after a refresh, local-adapter catalog entries (webllm / transformers-js) automatically inherit the new source — they look up via `qualityInfoFor()` at module load.

## Per-source notes

### Artificial Analysis

- **Endpoint:** `https://artificialanalysis.ai/api/v2/data/llms/models`
- **Auth:** `x-api-key` header. Free tier: 1000 req/day.
- **Attribution:** required for downstream use (per AA T&Cs). The README's reframe section credits AA as a default source.
- **Matching:** AA identifies models by their own naming (varies — sometimes `provider/model` slugs, sometimes display names). The fetcher tries `name` and `slug` fields, case-insensitive, against the HF base model id used as the target key. **First-run risk:** if AA's naming has drifted, the script logs `[aa] response has N models but none matched targets — check naming` with a sample of names to inspect. Fix the matching predicate in `fetchAA()` accordingly.
- **Response shape:** validated by Valibot (`AAModelSchema`). Schema is loose (accepts unknown extra keys) but expects either `intelligence_index` or `evaluations.intelligence`. If AA changes the shape, Valibot reports the path that failed.

### HuggingFace Open LLM Leaderboard v2

- **Endpoint:** `https://datasets-server.huggingface.co/rows?dataset=open-llm-leaderboard/contents`
- **Auth:** none (public).
- **Columns captured:** `Average ⬆️`, `IFEval`, `BBH`, `MATH Lvl 5`, `GPQA`, `MUSR`, `MMLU-PRO`.
- **Per-benchmark scores** (`hfBenchmarks`) are stored even though the library doesn't use them today — kept for future per-capability work without a re-fetch (see DESIGN.md§Deferred).
- **Coverage:** only OSS instruction-tuned models. Cloud frontier models are not on this leaderboard.

### Arena ELO — stubbed

The blend formula references Arena ELO but no fetcher is wired. Historical reason: LMSYS's dataset URL keeps moving (`lmarena-ai/chatbot-arena-leaderboard` → `lmsys-org/` → Gradio-Space-only API). The current script logs `[arena] skipped (no stable public dataset wired)`.

#### Arena reactivation

Reactivate when one of these holds:
- LMSYS publishes a stable HF Datasets URL or REST API contract.
- A reliable third-party aggregator exposes Arena ELO under a stable schema (e.g. via Artificial Analysis's API — if so, the Arena signal piggybacks on AA and this stub is removed entirely).

To reactivate, replace the body of `fetchArenaELO()` in `scripts/refresh-benchmarks.ts` with the new fetcher; update the composite test cases in `tests/refresh-benchmarks.test.ts` to cover the `hf + arena` blend path with real data.

## Deferred work

### Cloud catalog auto-refresh

Currently, cloud catalog JSONs (e.g. `src/adapters/anthropic-catalog.json`) carry hand-curated `quality` numbers with `qualitySource` defaulting to `'editorial'` via Valibot. AA covers most of these models, but auto-rewriting the catalog JSONs requires a canonical-id → AA-name mapping per model. That mapping needs first-run verification with a real AA response (the fetcher logs sample AA names when no targets match).

Path to enable:
1. Run `bun run scripts/refresh-benchmarks.ts --dry-run` with `AA_API_KEY` set.
2. Inspect the `[aa] sample AA names` log to learn AA's naming convention.
3. Build a `Map<ModelId, AAName>` (or update `fetchAA`'s `targets` to include cloud canonical ids).
4. Extend `buildBenchmarks` to write to catalog JSON files (per-provider) where AA covers the entry.
5. Add tests for the cloud-catalog writer.

### Per-capability scoring

The script fetches `hfBenchmarks` per-benchmark columns and stores them. The library doesn't use them today (single composite `quality` per entry). The shift analysis in `scripts/per-capability-shift.ts` will determine when per-capability earns its surface. See DESIGN.md§Deferred for the gating criteria.

## Schema migrations

The `benchmarks.json` shape evolves additively. New optional fields are added without bumping a version field — Valibot's `v.optional()` makes them backwards-compatible. Renames or required-field additions require:

1. Update `BenchmarkEntrySchema` in `src/registry/quality.ts` AND `scripts/refresh-benchmarks.ts`.
2. Re-run the refresh script (which preserves unrecognized fields).
3. Hand-port any existing entries that don't fit the new shape.

If the catalog JSON shape (`CatalogJsonSchema` in `src/adapters/catalog.ts`) changes, all 11 cloud catalog files need to round-trip through the schema. Tests in `tests/quality-source.test.ts` cover the default-value path.
