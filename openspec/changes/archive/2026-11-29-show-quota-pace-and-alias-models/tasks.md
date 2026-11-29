## 1. Contract types

- [x] 1.1 Extend `UsageGroup` with optional `pace {multiplier, burnPerHour, exhaustAt?, sampleMinutes}`, `UsageDocument` with optional `session {status, authIndex?}`, and the catalogue type with optional `aliases [{alias, model, provider}]`; `npm run typecheck` passes.
- [x] 1.2 Send `session` and `model` query parameters on the usage request; test that the URL carries them and that a response without the new fields still parses.

## 2. Footer

- [x] 2.1 Duration formatter (`4:40`, `2д4ч`, round down) and multiplier formatter with colour thresholds; unit tests for the boundaries (59 min, 23:59, 24 h, 1.0x, 1.5x).
- [x] 2.2 Render reset countdown and the conditional multiplier in `status-quota.ts`; tests on fixed documents for the four spec scenarios including an old bridge.
- [x] 2.3 Use the session-bound account when `session.status = "bound"`, otherwise the current aggregation; test the bound-vs-max scenario.

## 3. Usage tab

- [x] 3.1 Redesign account window rows in `ui-usage.ts`: bar, percent, `↻`, pace, burn per hour, `out HH:MM` / `lasts` / `pace: collecting`, session marker; snapshot tests for the four scenarios at widths 80 and 120.

## 4. Alias models

- [x] 4.1 Register `latest/<alias>` models from catalogue aliases with metadata copied from the resolved model; test registration and the no-aliases case.
- [x] 4.2 Pin on `session_start` (startup/new/fork) and `model_select`: switch to the resolved concrete model, warn when unresolved; tests for pin, resume keeps the pinned model, unresolved warning, no recursion.

## 5. Release

- [x] 5.1 README: footer format, Usage tab, `latest/*` models; bump to 0.5.0.
- [x] 5.2 Manual check in Pi against production with pi-bridge 0.11.0: footer countdown, multiplier appears when forced (fixture or low quota), `latest/opus` pins `claude-opus-5-5`; then publish to npm.

## 6. Routing account and auto-allowed versions (owner request, round 2)

- [x] 6.1 Consume `routing`, `priority`, `weight`, `session.lastServed`; choose the footer account per the new precedence (lastServed → bound → active tier share-weighted → max); `→label` on fallback; tests for the four scenarios.
- [x] 6.2 Usage tab: `prio`/`w`, `▶` + share, ordering by priority; tests for both scenarios at widths 80/120.
- [x] 6.3 Register alias targets of whitelisted families automatically using the published `pattern`; tests for new version and family not allowed.
- [x] 6.4 design.md: record the timings introduced by the review fixes (alias catalogue freshness 30 min, 8 s fetch wait, 5 min binding expiry, 30 s footer tick) and the new precedence.

## 7. Owner correction: no fallback marker

- [x] 7.1 Remove the `→label` footer prefix and the `lastServed` step from the footer precedence (bound → active tier → max); the Usage tab `◆ this session` follows the bound account only; update tests to the five scenarios of "Footer reflects the account that routes the session".
