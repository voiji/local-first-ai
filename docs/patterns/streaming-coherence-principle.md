# Streaming coherence: one message comes from one mind

When a system streams output from multiple possible sources — multiple LLMs, multiple database replicas, multiple search shards — there's a tempting optimization: if the current source fails mid-stream, transparently swap to another and keep streaming. The consumer sees a successful response; the failure is hidden.

This is wrong, and the reason it's wrong generalizes far beyond LLMs.

## The principle

**One user-visible artifact comes from one source.** The consumer perceives the output as a coherent unit produced by a coherent process. Splicing across sources mid-output produces something that looks like a single artifact but isn't — it's a Frankenstein with stylistic, factual, or structural seams the consumer can't see but will trip over.

For LLM streams: GPT-4 and Claude have different voices, different factual priors, different tool-use patterns. A response that starts in one and finishes in another isn't "two LLMs gracefully cooperating." It's incoherent text that happens to be grammatical. Tool calls that reference earlier reasoning the new model didn't produce. Style shifts mid-paragraph. Refusals halfway through completions. The consumer can't debug it because the seam is invisible.

## The design implication

The point at which output becomes user-visible is the commit boundary. Before the boundary, the system can transparently retry, swap, or recover — the consumer hasn't seen anything yet, so failures are private. After the boundary, failures must surface as failures. Hidden recovery becomes hidden corruption.

For a streaming LLM call: the first content chunk is the boundary. Pre-content failures (auth, network, rate-limit before any token streams) are retryable across candidates because the consumer's response is still abstract. Post-content failures must propagate as errors — "stream interrupted" is honest; "stream silently swapped to a different model and continued" is not.

## The generalization

Any system that produces composed output from variable sources hits this. The pattern applies to:

**Multi-shard search.** A query fans out to shards; some return faster than others. Returning a "complete" result page that includes some shards' data and silently drops others' isn't graceful degradation — it's lying about completeness. Either the partial result is labeled as such, or the missing shards' absence makes the result wrong.

**Database read replicas.** A transaction reads from replica A, then A goes down mid-transaction. Failing over to replica B and continuing the transaction looks transparent but isn't — B may be at a different replication lag, returning data inconsistent with what A returned earlier. The transaction must abort, not silently swap.

**UI rendering with progressive enhancement.** Different parts of a page come from different timestamps; a user reads the page assuming everything is from "now." If part of the page rendered from a stale cache while another part rendered from live data, the user sees an incoherent state — a count that doesn't match the list it summarizes, a status that contradicts its detail. The pattern: render the whole atomic unit from one snapshot, or label the parts.

**Multi-source data joins.** Joining records across sources is fine when the sources represent the same domain at the same time. Joining records where source A is current and source B is hours stale produces a result that "exists" but doesn't correspond to any real state of the world.

## The discipline

The design move is identifying *the atomic unit*: the thing the consumer perceives as coherent. For LLM streams, it's the assistant message. For search, it's the result page. For transactions, it's the read set. For rendered UI, it's the visual frame.

Within the atomic unit, don't splice sources. Between units, consistency is the consumer's problem (or your next coherence boundary).

The mistake is splicing within the unit because the seam is technically invisible. *Technically invisible* is not the same as *actually correct*. The consumer's downstream code, eyes, or expectations will trip on what the system pretended was seamless.

## The quotable form

"One assistant message comes from one mind" is the LLM-specific phrasing. The general form: "One coherent artifact comes from one coherent process." The temptation to violate this comes up wherever failover is possible mid-output. The discipline is recognizing that the boundary at which the consumer starts seeing output is also the boundary at which sources must commit.
