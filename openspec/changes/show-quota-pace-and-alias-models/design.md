## Context

0.4.3 renders the footer in `src/status-quota.ts` from the cached usage document
(polled every 15 s, contract v2), aggregating the maximum remaining fraction across live
accounts per 5h/7d window of the current model's provider (`anthropic → claude`,
`openai → codex`). The Usage tab (`src/ui-usage.ts`) lists accounts and groups with reset
times. Models are registered per provider in `src/apply.ts` from the `well-known`
catalogue. Pi fires `session_start` (reason startup/new/resume/fork/reload) and
`model_select` (on `/model`, cycling and `pi.setModel`), and restoring a session does not
fire `model_select`.

## Goals / Non-Goals

**Goals:** a footer that stays as short as today when all is well and says the one thing
that matters when it is not; a Usage tab that answers "how fast and until when"; model
selection by family that never breaks the prompt cache mid-session.

**Non-Goals:** classifier registration and task routing (later change); computing pace in
the client (the bridge owns history so every Pi instance sees the same number).

## Decisions

- **Pin by switching models, not by rewriting requests.** On `session_start` with reason
  `startup`/`new`/`fork` and on `model_select`, if `ctx.model` is `latest/*`, call
  `pi.setModel` with the resolved concrete model. The session file then records the concrete
  model, so `resume` keeps it without extra state, and the prompt cache is never broken by a
  silent upgrade. Rewriting `model` in `before_provider_request` was rejected: the UI would
  show an alias while billing and cache follow another id, and resumed sessions would drift.
- **`latest/` provider name** keeps aliases visually separate from concrete models and
  reads naturally in agent definitions (`model: latest/opus`). It is registered with the
  same base URL and key; requests never actually go out under it because of the pin, and
  if they did the bridge router would still resolve the alias.
- **Footer formats**: `↻4:40` / `↻2д4ч`, multiplier only at `>= 1.0`. Durations round down
  to minutes; the footer refreshes on each poll, so the countdown moves every 15 s.
- **Session account**: pass `session=<sessionId>&model=<modelId>` on the usage request. The
  shared client cache is per document; the session field is read per request, so the poll
  remains one request.
- **Pure render functions** for footer and Usage rows, unit-tested on fixed documents and a
  fixed clock.

## Risks / Trade-offs

- [`pi.setModel` inside `session_start` re-fires `model_select`] → the handler is a no-op for
  concrete models, so the recursion ends after one hop; tested.
- [Subagent sessions inherit `latest/*` from a definition before the catalogue is loaded] →
  the extension awaits catalogue load in its factory (already the case for provider
  registration); unresolved aliases warn and leave the model as is.
- [Footer width] → the multiplier adds at most 5 characters and only in the warning state.

## Open Questions

- Provider prefix `latest/` versus reusing the configured proxy prefix — `latest/` proposed;
  easy to rename before release.
