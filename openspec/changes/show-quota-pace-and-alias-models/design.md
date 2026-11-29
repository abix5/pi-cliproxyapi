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
  1. the `session` affinity account when `status = "bound"`, the binding is fresh (not
     expired) and the account belongs to the current model's provider and reports quota;
  2. the provider's active routing tier (`routing.active`): remaining and pace multiplier are
     the share-weighted averages over its live accounts with a share above 0, and the
     countdown is the largest-share account's. Under fill-first the whole top priority is
     active but only the first account has a share; the zero-share accounts never count, even
     when the share-1 account lacks a window. Only when no active account reports a positive
     share is the tier spread evenly. A missing share is kept absent, not read as 0;
  3. old bridge (no account marked active): the maximum remaining across live accounts.

  `session.lastServed` (a single request served elsewhere) never changes the footer. There is
  no fallback marker, label or arrow: when the host rebinds the session the footer simply
  follows the new account. Model selection never awaits any of this: the footer paints from
  the cache and refreshes in the background.
- **Usage tab routing view**: account headers carry `prio N`; `w N` when the strategy is
  `weighted-round-robin` or the weight differs from 1; `▶` on the active tier, with each
  share when the tier has more than one account. Accounts are listed by provider, then
  priority descending (stable within a tier). The `◆` session marker is shown only on the
  account the session is bound to; `lastServed` alone marks nothing. Rows are fitted in
  terminal cells, and a window label is shortened before the pace forecast is cut.
- **New versions of an allowed family**: the catalogue publishes an anchored regexp
  `pattern` per alias. When a built-in provider's whitelist has a model matching it, every
  version of that family the proxy serves that is not older than the oldest whitelisted one
  (versions compared on the captured numbers, as the bridge does; ids matched without an
  `<upstream>/` prefix) is registered with that provider although it is not whitelisted. So
  `latest/<alias>` pins the newest version, and a session pinned to the previous one still
  resumes on it after the alias advances, for as long as the proxy serves it.
- **Patterns are not trusted as regexps**: JS `RegExp` backtracks and runs synchronously on
  Pi's event loop, unlike Go's engine. A pattern is used only inside a safe grammar —
  anchored `^…$`, literal characters (`\.` escaped), `\d+`, `(\d+)`, at most four flat
  optional groups `(?:…)?` that start with a non-digit literal, no digit run directly
  followed by another digit, at most 256 chars, a leading Go `(?i)` allowed. That covers
  the bridge's built-ins such as `^claude-opus-(\d+)(?:-(\d+))?$`. Anything else is
  ignored once with a warning: the family is not auto-allowed and only whitelisted targets
  are aliased, as with a catalogue without patterns.
- **Alias catalogue freshness**: a resolution older than 30 min (`ALIAS_MAX_AGE_MS`) is
  revalidated before a session is pinned with it, waiting at most 8 s
  (`ALIAS_REFRESH_WAIT_MS`); if the bridge does not answer in time the last known
  resolution is used, and a failed attempt is not repeated for 60 s. A fallback to
  `/v1/models` lists models but says nothing about aliases, so it keeps the last known
  aliases with their original age (and counts as a failed refresh); only the bridge's
  catalogue, an explicit empty `aliases` included, replaces them.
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
