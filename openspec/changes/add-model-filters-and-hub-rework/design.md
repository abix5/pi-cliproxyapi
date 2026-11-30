## Context

The branch contains an unreleased 0.6.0 implementation. The filter grammar, persistence, registration baseline and footer fit are useful. The three-panel Models screen is not: a rule that matches four models can turn on only three, yet the old input showed only matches. Worse, the picker exposes stable names without showing who owns them, where they point or what happens to an existing session. This revision replaces those interactions rather than layering more shortcuts onto them.

## Goals / Non-Goals

- A user at 80×24 can explain a selection, stage a rule, see its net effect, adopt or define an alias, and connect a proxy without leaving the hub.
- New sessions follow the newest eligible version; running/resumed sessions use their concrete binding. Resolved keys and other credentials never become display text in a report.
- Keep the existing filter contract, discovery fallback, quota arithmetic and external footer format. Do not implement server-side alias management, task routing or a general config-file editor.

## Decisions

### Selection is computed once per draft or saved snapshot

Keep optional provider `include` / `exclude`, omitted on save when empty. Match whole ids case-sensitively with `*` as the only wildcard, input bounds 128/256, no regex evaluation. `discoveryExcludes` removes candidates only in fallback discovery; it cannot be undone by an include. Built-ins see their catalogue subset; custom groups see compatible pool models, with explicit ownership first (config order), then pattern-only owners by ordinal group name. Unsupported APIs cannot own models. Keep metadata, overrides, explicit ordering and the existing compatibility exception for duplicate explicit entries. The UI counts distinct selectable ids, not config entries.

Replace the server family expansion inside the shared resolver. Compute eligible local alias winners from candidates **before** requiring a row to be on: otherwise an alias would need a redundant include. An explicit model stays on even if excluded, but that exclusion still disqualifies it *as an alias target*. A normal exclude beats include, alias selection and retention. Use the union of explicit models, included models, current targets and actually bound targets that still qualify. Report the cause and contributors to previews; an explicit target says `by hand`, not merely `alias`. Never register all version matches just because a family exists. Preview a proposed rule by comparing selections with and without the rule, not by counting glob hits. Do not fetch while typing.

Re-evaluate on startup (including headless cache), revalidation, periodic refresh, hub refresh and pre-pin refresh. Refresh registers the latest **saved** config, never a stale copy or unsaved draft; reject a catalogue fetched for an endpoint/key which changed in flight. Editing a connection or testing credentials is not a switch of the live namespace. Stale results from a previous connection/test cannot overwrite current UI state.

### Local definitions, registration and binding are separate

Config example: `"aliases": [{"name":"my/cheap","provider":"anthropic","pattern":"claude-haiku-*"}]`. No server write. Normalize a bare name under `latest`, reject collisions with actual providers or duplicate full names. Capture a numeric version at the star and compare integer components left to right (`6.10 > 6.2`, `5-6 > 5-5`); a qualifier in the capture is not a version. An excluded winner falls back to the next eligible match. Unresolved definitions survive edits/restarts, not as placeholder picker models. Show why: no match, invalid version or all matches blocked. `/model` gets one provider per local prefix; copy the resolved model's capabilities/limits/cost and label the item `cheap · now claude-haiku-5-5`.

On alias selection resolve locally and pin via the existing concrete-model switch. Preserve the 30-minute stale threshold and eight-second pre-bind wait. Never dispatch a local alias string as a fallback. Record **successful bindings**, not every transient winner, in durable proxy-scoped state beside the caches, separate from config. A prior binding remains selectable after advancement and restart while served; turning off a kept-only row warns that resume may stop working. Stage that opt-out until Save, then ensure retention cannot resurrect it. Independent headless/interactive bindings must not overwrite one another. Refresh registers models but never switches a concrete session.

### One frame, one draft

Tab order is `1 Models | 2 Aliases | 3 Usage | 4 Settings | 5 Diag`. Bracket the active tab; reserve the right side for the saved `/model` total or the after-save projection, using compact labels at 80 cells. Top border: save/dirty count, offline status or actual save result. Then tabs, divider, 14 body lines and bottom border: 18 lines at 80×24. Lists reserve the last three body lines for Selected (what this is; what the focused action does). At 60–79 shorten secondary text with ellipsis, not whole sections; below 60 show the existing minimum-width notice. Use terminal display cells, not JS string length.

Browse: Tab/Shift+Tab or 1–5 change tabs, arrows/page/home/end navigate, `s` saves the shared draft, `r` reloads using saved settings, `?` explains, q/Esc closes. No global `c`, `e setup`, `[`/`]`, pane Tab or vim aliases. In forms, arrows/Tab move fields, horizontal arrows change choices, Ctrl+U clears, Enter accepts **to draft**, Esc cancels. Text filters and inputs own printable keys; do not interpret a typed `q` as close. Help uses the top half for the mental model (Models, rule precedence, local aliases, session pinning and save); bottom half for current/global keys. If space is tight, omit low-priority footer hints, not help/close in browse mode. Only input/modal controls appear during editing/confirmation.

On dirty close show up to five concrete changes and `… N more`; redact secret edits. `s` saves and closes on success, `d` explicitly discards, Esc returns. No second-q discard. Save must distinguish persisted config from actual registration success. With a matching cache show its age (`4:40`, `2д4ч`); without one, Models and Aliases explain the failure, saved counts and recovery keys `r`, `4`, `5`. No “0 models · saved” masquerading as data loss.

### Models and Aliases

- Models: a scrolling horizontal provider strip (enabled/total), Rules with signs and match/effect, then candidates sorted by name with a `why` column. One cursor traverses both sections. Current range and direction are visible on longer lists. `/` and `o` narrow without editing. Keep custom group creation/deletion on `N`/`D` with confirmation for deletion. Distinguish first-run onboarding, empty provider, empty filter, no enabled rows and no catalogue.
- Space on an unmatched row enables by hand; Space on a rule/alias-only row adds an exact exclusion without changing the user's glob. On a kept row, explain the resume consequence. Keep protections against unsupported APIs and unrepresentable exact exclusions. Selected identifies competing rules or fallback targets, not just a symbol.
- Rule `n/e/d`: New/Edit rule takes Kind and Pattern; start `gpt-*-sol` from `gpt-6.1-sol`, otherwise show the example. Effect might read `4 match · 3 turn on · 1 already on`; preview changed matches first, then other matches and nonmatch count. Empty, duplicate, overlong, exact and valid future-only patterns have distinct explanations. Enter returns focus to the staged rule, not an unexplained count.
- Aliases: owned definitions above matching suggestions; one cursor, columns name/provider/pattern/now. Offer only the old eight names, hide occupied names or duplicate provider/pattern pairs. `a`/Enter adopts one, `A` adopts visible suggestions, `n/e/d` edits the local draft. The New/Edit form shows Name, Provider, Pattern and live Resolves to: newest first, skipped captures and explanations, projected picker label and whether Models changes. Missing or all-excluded targets warn but do not prevent saving. Nothing reaches Pi until global Save.

### Settings and Diag

Open the same Settings tab for `/cliproxy` with no usable config and for `/cliproxy-setup`; no preliminary wizard, nested setup modal or `c` shortcut. The current wizard edits endpoint, API key and provider prefix. Include the existing `refreshIntervalMinutes` (0 = off) and optional `proxy.usageKey` for the legacy sidecar. Keep the current endpoint `/v1` check, prefix slug check and key formats (literal, `$ENV`, `!cmd`, supported existing file path); preserve source expressions rather than writing resolved secrets. Mask keys even in field editing and sanitize error/test/diff text. A field error leaves input open, saved config untouched. First run explains test/save and Models/Aliases next. Do not invent unsaved settings merely by opening the tab.

`t` tests the draft endpoint/key using a read-only catalogue request. Display progress, a redacted result or a specific repair, without applying, persisting or populating the saved connection cache. `r` is deliberately different: a refresh of saved state. Diag is a list of checks with severity, explanation under the cursor and a recovery key: endpoint, key resolution, optional usage key, catalogue freshness, effective registrations, rules, unresolved aliases, conflicts, fallback excludes and config/version. It links to Settings or Aliases for edits; it is not an editor.

### Usage and the independent status line

Current session provider first and expanded; other headers remain useful when folded. Show account count, quota bar/percent/countdown and only a shortage multiplier. `←→` fold/open, `f` toggles all; cursor over groups and accounts. `◆` identifies the bound account; `serves new requests` identifies active routing and is not the cursor. Selected gives priority, counters, last request and routing detail; `v` exposes details for all and includes disabled accounts. In a shortage show multiplier and exhaustion clock; no `0.7x`, `lasts` or `pace: collecting` in normal rows. Keep existing aggregation precedence, durations and tested half-width budget for the Pi status line, independent of the hub's bottom key hints.

## Risks / Trade-offs

A version-like date is numeric and can sort above a short version; expose candidates rather than pretending to understand release channels. Migration preserves names, not all incidental versions auto-enabled by the old family floor. Pre-upgrade sessions already contain a concrete model; migration cannot infer every past binding. Protect explicit models and never rewrite session files. A missing model cannot be made resumable by a UI label. Multiple concurrent sessions make stale writes and cross-proxy binding leakage important regression cases.

## Migration Plan

1. Distinguish no config (initialize `aliases: []` on first save), an existing legacy config without the key (pending), and a present collection including `[]` (already owned). An unrelated save while pending must not prematurely stamp `[]`.
2. For a pending upgrade, wait for usable live legacy catalogue evidence. Compute what 0.5.0 actually exposed under the old config, including disabled/colliding providers; translate effective historical names to local patterns, not arbitrary server regexes. Persist once without dropping other config. A failed write must be retryable; do not report migration success until durable.
3. Notify with the imported count and `/cliproxy → Aliases`. A deleted local alias stays deleted; a matching suggestion may reappear. Never re-seed from the bridge on refresh. Downgrading loses local alias semantics; keep a backup before running a version that does not preserve new keys.

## Open Questions

Resolve these boundaries before checking off their affected tasks. They do not reopen the owner's five approved alias decisions.

1. **Explicitly disabled provider:** the existing resolver makes every row off when `enabled: false`; an alias is supposed to enable its target. Should adding such an alias explicitly enable that provider in the draft, or leave the alias blocked until the user enables it? Do not silently override an explicit disable.
2. **Missing explicit id:** the approved mockup says `ON · by hand · gone from proxy`; the existing resolver marks it off/unregistrable, and the dot is defined as picker membership. Which indicator should distinguish configured intent from actual availability? In either case retain the warning/removal action and never count it as registered.
3. **Usage summary with both windows:** the existing group header has both 5h and 7d; the mockup shows one labelled summary. Which window wins at 80 columns when both exist? Keep footer aggregation unchanged; do not silently drop a shortage.
4. **Unregistered alias requested by a default/agent:** the existing pin hook sees a selected model; an unresolved local alias is deliberately absent from the registry. Verify whether Pi surfaces the rejected request before promising a notification on this path. Diag/Aliases must always explain it; never forward the alias string.
5. **Pre-upgrade retention:** a 0.5.0 session file records a concrete model, but the old family floor could register that model without an explicit pin. How should an already-started session on a still-served, now non-winning family version be identified on first upgrade when no local binding history exists? Do not silently import the entire family or rewrite old sessions.
