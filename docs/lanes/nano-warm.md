# Lane nano-warm: the cloud answers while Nano warms up

Branch `lane/nano-warm`, base `993bf56`. Tracer tier. Work done on 2026-12-10.

## The finding

In Google Chrome with Gemini Nano `available` and a cloud key, Nano answered call 1. Right after Chrome starts, that answer took 16 s to 21 s (`lane/handover:docs/lanes/handover.md`). Later Nano calls took about 3 s. Groq answered in 0.3 s.

## The owner's decision (2026-12-10)

Configure a cloud provider. Then, when the router is made, the router starts Nano in the background. Until Nano is warm, calls go to the cloud. After that, Nano answers.

## Spec

- If all of these hold, a warm-up of the built-in model starts as `aiRouter()` returns:
  - the snapshot says `promptApi: true` (Chrome reported `available`),
  - the root configuration has an eligible cloud model (`filterEligible`, no capability required),
  - the built-in row is eligible under the root configuration.
- The warm-up asks for no download. It runs only from `available`, and the call-time check (`assertOnDevice`) refuses every other state before a session opens.
- While the warm-up has not ended well, the built-in model is "cold". In the candidates of a call (`pickCandidates`), a cold model goes after every other model that serves now. `control.current` and `control.candidates[].available` read it as not serving. So the cloud answers. The cold model stays a candidate: when every other model fails, it answers last.
- When the warm-up ends well, each control reads the ranking again. `control.current` moves to the built-in model, and `upgrade` fires once per control. This is the path of a finished WebLLM load (`refresh`, `moveToward`).
- A call pinned to the built-in model waits for the warm-up, then goes to the model. It never goes to the cloud.
- With no eligible cloud model, the router starts no warm-up and nothing changes: Nano answers call 1, and the call waits for Chrome.
- A warm-up that fails fires `prep-error` with the id of the built-in row and `final: true`. The model stays cold for that router, so the cloud keeps answering. The warm-up is not tried again.
- `prep` does not turn the warm-up off. `prep` governs downloads, and the warm-up downloads nothing.

## Seam scan

<!-- filled below -->
