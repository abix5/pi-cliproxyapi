## Why

The footer shows how much quota is left, but not when it resets or whether the current
pace will last, and it shows the best account rather than the one the session actually
uses. Models are picked by exact version, so sessions and agent definitions keep pointing
at retired models. The bridge change `add-quota-pace-and-model-aliases` now publishes the
pace, the session-bound account and resolved family aliases; the extension has to show and
use them.

## What Changes

- Footer: each window shows remaining, time to reset and — only when the pace would exhaust
  the window before reset — the pace multiplier:
  `5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч` normally, `5h ⣤31 ↻4:40 2.1x` when it will not last.
  Reset is `h:mm` under a day, `NдNч` above. Multiplier yellow at 1.0–1.5x, red above.
- Footer uses the account the session is bound to (bridge `session` field), falling back
  to the current max-remaining aggregation when unbound.
- Usage tab redesign: per account and window a bar, remaining, reset countdown, pace,
  burn per hour and projected exhaustion time, with the session's account marked.
- Alias models: register `latest/opus`, `latest/sonnet`, `latest/haiku`, `latest/fable`,
  `latest/gpt-astra`, `latest/gpt-sol`, `latest/gpt-terra`, `latest/gpt-luna` from the
  catalogue. Selecting one (by `/model`, default model setting or an agent definition)
  switches the session to the concrete newest model, so the version is pinned for the
  session's lifetime and new sessions get the newest one.
- Send the Pi session id to `usage` so the bridge can report the bound account.

## Capabilities

### New Capabilities
- `quota-status-line`: footer quota segment with reset countdown and pace warning for the session's account.
- `usage-view`: Usage tab with pace, burn rate and exhaustion forecast per account window.
- `alias-models`: selectable `latest/*` aliases that resolve to the newest model and pin it per session.

### Modified Capabilities
<!-- none: the repository has no main specs yet -->

## Impact

- Code: `src/status-quota.ts`, `src/ui-usage.ts`, `src/ui-hub/view-usage.ts`,
  `src/fetch-usage.ts` (types, session query), `src/fetch-models.ts` (aliases),
  `src/apply.ts` (register `latest` provider), `index.ts` (session_start / model_select pin).
- Depends on pi-bridge 0.11.0; with an older bridge every new element is simply absent.
- Release 0.5.0 to npm; the owner updates with `pi update`.
- Classifier models and task routing are a later, separate change.
