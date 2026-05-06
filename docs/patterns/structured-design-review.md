# Structured design review: counter-documents over comment streams

Most design review happens as line-by-line comments, Slack threads, or free-form responses. For code review, this works — the artifact is small, concerns are local, the review tool handles the structure. For design review at any meaningful scope, it doesn't. The format loses signal: micro-feedback on phrasing crowds out structural concerns; reviewers can raise issues without weighing them; the design lead has to do the work of figuring out which concerns matter and which are just noticed.

The pattern that works better is asking reviewers to write structured counter-documents in a fixed shape.

## The shape

Four sections, in order:

**What works.** The reviewer commits to a position on the design's strengths before raising concerns. This is the tax that prevents a review from being a pure complaint stream. If a reviewer can't articulate what's strong, they probably haven't engaged with the design enough to critique it usefully.

**What to question.** The substantive concerns. Each is a real point the design lead has to address — not phrasing nits, not "I would have done it differently," but "this design choice has a problem with case X, here's why."

**What's missing.** Gaps the reviewer noticed: cases not handled, edge conditions not specified, assumptions not justified. Distinct from "what to question" because the issue isn't that something's wrong; it's that something's absent.

**Net.** The verdict. "Ship it." "Lock it after these three items." "Rework the routing pipeline before continuing." The reviewer commits to a recommendation, not just a list of issues. This is the section that forces proportionality — three small concerns and a "ship it" net is different from three small concerns and a "back to the drawing board" net.

## Why this works

**Forces proportionality.** Reviewers can't dump every concern they noticed. They have to weigh them against the strengths section and the net verdict. A reviewer who finds five issues but writes "ship it" is signaling that the issues are small; one who finds three issues but writes "do not ship" is signaling structural problems. The shape encodes the magnitude information the design lead needs.

**Forces verdicts.** The "Net" section commits the reviewer to a recommendation. Without it, reviews can hedge indefinitely — every concern raised, no opinion taken. Counter-documents make the reviewer say "given these concerns, here's what I think you should do." That's the actionable output.

**Comparable across reviewers.** Five reviews in the same shape stack cleanly. The design lead can read all the "What works" sections together (looking for what reviewers consistently appreciate, which validates the core design), all the "What to question" sections together (looking for repeated concerns, which signal real issues vs idiosyncratic ones), all the "Net" sections together (looking for the recommendation distribution).

**Discourages noise.** A structured format makes line-level micro-feedback feel out of place. Reviewers self-censor toward higher-level concerns because the structure asks for "what works," not "this sentence could be clearer." Phrasing nits go in a separate channel or just don't get raised.

## What it isn't good for

This pattern is for reviews of meaningful scope — designs that took days to write and will take weeks to implement. For small things (a single function, a paragraph, a tweak to existing code), structured counter-documents are overkill. The format costs the reviewer 30 minutes; the artifact has to be worth that investment.

It also doesn't replace conversation. Counter-documents are a good *initial* response to a design; they shouldn't be the *only* response. After receiving structured reviews, the design lead should still talk through the substantive concerns directly — but those conversations are now grounded in artifacts, not spontaneously generated objections.

## The asymmetry it creates

Reviewers who write counter-documents put more effort in than reviewers who write comments. That's the point — but it means you can't expect everyone to write them. A useful pattern: ask one or two senior reviewers for counter-documents, let everyone else comment freely. The counter-documents anchor the review; the comments fill in around them. The design lead reads the counter-documents to understand structural concerns, the comments to catch local issues.

Don't ask everyone for counter-documents. The pattern works because the format costs effort; making it mandatory removes the signaling value. The reviewers who choose to write them are signaling they care enough about the design to engage at that depth, which is exactly the engagement you want anchoring the review.
