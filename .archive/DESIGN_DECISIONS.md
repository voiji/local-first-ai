# Design Decisions

## Quality-score sourcing (Hour 3, Slice 1)

**Decision:** Hybrid composite (Option C from IMPLEMENTATION_PLAN D0.5).

When Arena ELO is present, normalize to [0, 1] via `(elo - 900) / 600` clamped.
When Open LLM Composite is present, use it directly.
When both are present, compose with weights `0.6 × eloNorm + 0.4 × ollmComposite`.
When neither is present, use a hand-curated value tied to family + size + recency.

**Why:** Coverage check on llm-pick's 18-entry benchmark dataset shows
6 entries with both, 11 Open-LLM-only, 1 ELO-only, 0 neither. Single-source
approaches leave coverage gaps (Arena ELO sparse for OSS, Open LLM Composite
absent for cloud frontier). Hybrid handles both ends. Hand-curate is the
safety net for new releases not yet in either dataset.

**Stability:** The composite weights and the ELO normalization constants are
NOT part of the public API. Per DESIGN.md v10, only the monotonicity envelope
is contracted. The numbers can be retuned in minor versions if real
deployment data shows them mistuned.

**Source of scores in Hour 3:** Hardcoded approximations in
`src/registry/{anthropic,openai}.ts`. The refresh script (deferred slice)
will write a `benchmarks.json` sidecar that overrides these at build time
once it lands.
