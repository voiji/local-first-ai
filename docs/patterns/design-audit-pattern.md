# The Ousterhouvian audit: detecting accretion in a design doc

Design docs that go through multiple review cycles tend to accrete. Each round, a reviewer raises a concern; the easy response is to add a config field, an event kind, an escape hatch. Each addition is individually justifiable. The cumulative effect is a swiss army knife with a deep module hidden somewhere inside.

The audit is a repeatable method for compressing such a doc back. It takes about an afternoon for a doc of moderate size, and it works because most "design" decisions in an accreted doc weren't load-bearing — they were reflexes to specific concerns that should have been handled differently.

## The method

Walk the config surface field by field. For each field, ask one of three questions:

**Is this consumer-supplied?** Information the library genuinely cannot have without being told — API keys, an explicit privacy preference, the consumer's identity for correlation. These survive the audit untouched.

**Is this inferable?** Information already present in the consumer's *use* of the library, just declared redundantly upfront. The call already encodes it; the surface re-asks for it. These should disappear.

**Is this knob-shaped?** A tunable parameter — latency budget, retry count, fallback strategy — that has a defensible default value and exists "for flexibility." These should disappear into internal defaults; if real consumer demand surfaces a specific gap, an escape hatch can be added later.

The vast majority of fields in an accreted doc fall into the second and third buckets.

## Worked example: smart-llm v8 → v9

The v8 design had 17 top-level config fields. The audit:

`task: 'chat' | 'write' | 'summarize' | …` — inferable. `generateObject({ schema })` already says "I'm extracting." `tools: [...]` already says "I need tool use." Pre-declaring the task is redundant with the call. **Cut.**

`needs: { tools, vision, json, contextLength, … }` — inferable. Same as task. The call's options encode every capability requirement. **Cut.**

`limits: { ready, prepare, download, cost }` — knob-shaped. Each has a sensible default. Consumers who need explicit caps can wait for v1.5; v1 buries them. **Cut.**

`prefer: 'local' | 'cloud' | 'cheapest' | 'fastest'` — knob-shaped. Internal ranking logic. **Cut.**

`mode: 'degrade' | 'strict'` — knob-shaped masquerading as a policy decision. The right behavior is strict; "degrade silently with a warning" is a bug surface, not a feature. **Cut to strict only.**

`evaluate`, `scores`, `extra`, `allow`, `deny`, `overrides`, `deterministic`, `id` — knob-shaped escape hatches, all advanced, none load-bearing for v1. **Cut to deferred.**

`providers`, `privacy`, `ambition`, `pin` — consumer-supplied. Survives.

17 → 4. The library does the same job; the surface dropped 75%.

## Survivor check

Even fields that pass the consumer-supplied test deserve a second pass: do they belong in the obvious surface, or are they escape-hatch-shaped?

`pin` survives the consumer-supplied test (the library can't know which model you want pinned), but it's not obvious-case material — it's a debugging and test escape hatch. The right placement is on the config (one field, optional), not in the model interface. The audit catches placement mistakes alongside surface mistakes.

## The deeper move: capability inference

The biggest cut — eliminating `task` and `needs` — wasn't just trimming. It was recognizing that the AI SDK's `doGenerate` and `doStream` methods already pass the consumer's intent through their options: tools, schema, message content, input length. The router can read these at call time and route accordingly. That's *more* accurate than upfront declaration because it sees the actual call shape, not a possibly-stale hint.

Capability inference generalizes. Whenever a config field is asking the consumer to predict their own future behavior, ask whether that behavior could be observed at use-time instead. If yes, the field is redundant.

## Why this is hard

The audit method is mechanical. The hard part is willingness to apply it after multiple rounds of review have already absorbed each concern individually. Every cut threatens to undo a reviewer's contribution; every defended field has a paper trail of justification. The audit requires reading the doc as if you'd never seen it, and asking whether the case for each field would survive a fresh design conversation. Usually it doesn't.

The signal that you need an audit: your config has more than ~6 fields and you can't articulate, in one sentence per field, why the library can't infer or default it. If you find yourself explaining "well, the consumer might want…" — that's knob-shaped, and it's probably wrong in v1.
