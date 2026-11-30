## Why

Turning a model on at the proxy still requires work in Pi, and the unreleased hub makes it hard to tell what a rule changed or where a stable model name comes from. The hub should show what Pi can select, why, and what a draft would change before anyone saves it.

## What Changes

- Keep per-provider whole-id `include` / `exclude` globs, explicit lists, single ownership of pool models, refresh from the saved config, and width fitting of the existing quota footer. No default include; fallback `discoveryExcludes` still runs first.
- **BREAKING**: the bridge no longer chooses Pi aliases or enables whole families. A local alias chooses and enables the newest eligible version; an exclusion prevents that target. Keep versions actually bound for started sessions. On upgrade, seed retention from the full concrete 0.5.0 registration snapshot while importing only effective server aliases; new installations start with suggestions, not eight active aliases.
- Replace the panels with five tabs: Models, Aliases, Usage, Settings and Diag. Give rules and aliases labelled forms with live results. Make connection setup part of the same draft, including on first run. Use one cursor, context-specific keys, and a counted save/discard confirmation.
- Show the least-remaining account’s own windows in each folded Usage group, put quota details under the cursor, show pace only for projected shortages and turn diagnostics into checks with recovery actions. Keep countdowns `4:40` / `2д4ч`; no change to the Pi status-line format.

## Capabilities

### New Capabilities
- `model-filters`: selection from explicit lists, globs, local alias targets and retained bindings; common reasons for registration and preview.
- `hub-shell`: compact navigation, Settings and Diag, a shared draft, offline recovery and safe close.
- `models-view`: provider strip, rules and sorted models, with live effects and explanations.
- `user-aliases`: local definitions and version selection, opt-in suggestions, migration and editing in the hub.

### Modified Capabilities
- `alias-models`: register local names, pin concrete models, retain bound versions, retire server family auto-allow.
- `usage-view`: foldable provider summaries, warning-only pace and account details on demand.
- `quota-status-line`: fit the existing segment to a width budget without changing its normal format.

## Impact

Extension config gains optional provider patterns and a local `aliases` collection. Bound targets are local state, not configuration. Registration, discovery/refresh consumers, session binding, slash command entry points, the hub, README and release checks change. No bridge change, new service, routing policy or dependency. Publishing is separate from this plan.
