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

Every `RegistryEntry` carries a `qualitySource: 'aa' | 'hf-blend' | 'editorial'` field. Consumers can read it from a `quality` function to react to provenance:

```ts
quality: (entry) => entry.qualitySource === 'editorial' ? null : useDefault(entry)
```

Stability: adding a new source value is a minor-version change; renaming or removing an existing value is major. See DESIGN.md§Public-API stability.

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
