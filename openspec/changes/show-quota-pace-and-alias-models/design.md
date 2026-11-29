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
  to minutes; the footer repaints from the cache every 30 s while idle (`QUOTA_TICK_MS`) and
  on every poll, so the countdown never lags by more than a minute.
- **Session account**: pass `session=<sessionId>&model=<modelId>` on the usage request. The
  shared file cache keeps one document for all Pi instances and the `session` field per
  session (keyed by session and model), so the poll remains one request. A binding is
  trusted for 2 min (`SESSION_BINDING_TTL_MS`; the owner refetches after that) and expires
  after 5 min (`SESSION_BINDING_EXPIRY_MS`): past that the footer stops naming the account
  instead of showing one the session may have left.
- **Footer account precedence** (first that applies):
  1. `session.lastServed`, when its `at` is under 5 min old (`LAST_SERVED_FRESH_MS`) and the
     account belongs to the current model's provider and reports quota — it is what actually
     served the session;
  2. the `session` affinity account when `status = "bound"` and the binding is not expired;
  3. the provider's active routing tier (`routing.active`): remaining and pace multiplier are
     the share-weighted averages over its live accounts (even weights when shares are
     missing), and the countdown is the largest-share account's;
  4. old bridge (no `routing`, no `session`): the maximum remaining across live accounts.

  Fallback marker: when the shown account (or the tier) has a lower priority than the
  highest priority among the provider's enabled accounts — cooldown or unavailability
  included, which is exactly when the router falls back — the windows are prefixed with
  `→<label>`, the e-mail local part cut to 8 characters. With no priorities configured all
  accounts are equal and no marker is shown. Model selection never awaits any of this: the
  footer paints from the cache and refreshes in the background.
- **Usage tab routing view**: account headers carry `prio N`; `w N` when the strategy is
  `weighted-round-robin` or the weight differs from 1; `▶` on the active tier, with each
  share when the tier has more than one account. Accounts are listed by provider, then
  priority descending (stable within a tier). The `◆` session marker follows the same
  lastServed → bound order as the footer.
- **New versions of an allowed family**: the catalogue publishes an anchored regexp
  `pattern` per alias. When a built-in provider's whitelist has a model matching it, the
  alias target is registered with that provider (if the proxy serves it) although it is not
  whitelisted, so `latest/<alias>` pins the newest version. A Go `(?i)` prefix becomes the
  JS `i` flag; an invalid or oversized (> 256 chars) pattern, or a catalogue without
  patterns, adds nothing and only whitelisted targets are aliased.
- **Alias catalogue freshness**: a resolution older than 30 min (`ALIAS_MAX_AGE_MS`) is
  revalidated before a session is pinned with it, waiting at most 8 s
  (`ALIAS_REFRESH_WAIT_MS`); if the bridge does not answer in time the last known
  resolution is used, and a failed attempt is not repeated for 60 s.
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
