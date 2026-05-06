# The reviewer-driven design trap

When a design doc goes through multiple review rounds, each reviewer raises concerns. The wrong response — and the easy one — is to grow the API surface in proportion to the concerns. Each addition is individually defensible. Cumulatively, you've built a system designed by committee, where every reviewer's concern is reflected as a config field or a flag.

The cure is recognizing that any concern has three possible homes, and the right one is usually not the API.

## Three homes for a concern

When a reviewer says "what about X?", you have three choices:

**The implementation absorbs it.** The library handles X correctly without consumer involvement. This is the Ousterhouvian default — pull complexity downward, define errors out of existence, make the failure mode impossible rather than configurable.

**Userland absorbs it.** X is real but doesn't need to be in the library. Consumers compose it from primitives the library already exposes. Maybe it's two lines of glue code; maybe it's a small helper package. Either way, it doesn't grow the library's surface.

**The API exposes it.** X is genuinely external information only the consumer has, or a policy decision that has no defensible default. Only this category should result in API surface growth.

The default should be the first. The second is the next-best. The third is the last resort. In an accreted design, the order is reversed: every concern goes straight to API surface.

## Diagnostic patterns

You're falling into the trap when:

- Each review round adds at least one config field, event kind, or method.
- The discriminated union for some output type keeps growing variants.
- Defaults grow more conservative each round (because each reviewer pointed at a footgun).
- The doc's "open questions" section grows faster than its "decisions" section.
- You can't write the README's first 10 lines without showing 4+ fields.

You're handling reviews well when:

- Reviewer concerns get absorbed into implementation behavior, not API.
- Surface grows slower than rationale (the doc explains *why* it didn't grow).
- New examples don't need new config fields.
- Defaults stay aggressive; footguns get fixed by changing the default, not adding an opt-in protection.

## Worked examples from a real review cycle

In one design conversation that went through eight review rounds, the temptation to add API surface showed up consistently. Some additions were declined; others were accepted only after sharpening the case.

**`mode: 'degrade' | 'strict'`** — proposed in response to "what if the configured filters eliminate every candidate?" The first response was to add a knob: degrade mode silently relaxes constraints with a warning event; strict mode throws. The audit pass cut the knob entirely. Strict is the right behavior; "silently relax" is a bug surface that hides misconfiguration. One reviewer's concern, zero API growth.

**`'preparing'` event** — proposed for telemetry consumers wanting a discrete "started downloading" signal. The audit response: detecting `null → 0` on the existing progress signal is two lines of userland code. Userland helpers are cheap; library surface is permanent. Concern handled, surface unchanged.

**`'cost-escalation'` warning** — accepted, because the alternative (silently routing to expensive frontier models during outages) is a real footgun the consumer can't observe without help. This earned its surface against a demonstrated failure mode the implementation couldn't prevent.

**`with()` method** — initially cut, then added back. The first cut was wrong because three independent routers using the same provider rediscover failures three times during one outage — that's correctness, not just efficiency. The addition earned its surface against a real bug, not a hypothetical concern.

The discipline: every addition needs to earn its surface against a specific demonstrated failure mode, not just a hypothetical concern. "What if someone wants X?" is not a demonstrated failure mode. "Without X, the following user-visible bug occurs" is.

## Why reviewers push toward surface

Reviewers are often optimizing for visibility of their feedback. Adding a config field makes the concern impossible to forget — it becomes part of the contract. Suggesting "handle this internally" requires trusting the implementation to actually handle it, which is harder to verify in a doc review. Suggesting "userland can do it" feels like dismissal of the concern.

Recognizing this dynamic doesn't make the reviewer wrong — they're often right that X matters. It just means the design lead has to actively translate "X matters" into the right home for X, rather than reflexively reaching for surface.

## The structural test

When you finish a review round, look at what changed in the doc and ask: did the API surface grow, the implementation behavior change, or the rationale prose grow? Healthy review absorption looks like rationale growing while surface stays roughly stable. Unhealthy looks like every reviewer's concern visible as a new field. The size of the diff between rounds is a useful signal — large diffs in the type definitions are a warning sign; large diffs in the prose explaining why something stayed unchanged are a good sign.
