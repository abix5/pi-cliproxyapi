## Context

The branch contains an unreleased 0.6.0 implementation. The filter grammar, persistence, registration baseline and footer fit are useful. The five-tab hub and its pattern-editing checkbox are not: a rule that matches four models can turn on only three, yet the old input showed only matches. Worse, the picker exposes stable names without showing who owns them, where they point or what happens to an existing session. This revision replaces those interactions rather than layering more shortcuts onto them.

## Goals / Non-Goals

- A user at 80×24 can explain a selection, stage a rule, see its net effect, define an alias, and connect a proxy without leaving the hub.
- New sessions follow the newest eligible version; running/resumed sessions use their concrete binding. Resolved keys and other credentials never become display text in a report.
- Keep the existing filter contract, discovery fallback, quota arithmetic and external footer format. Do not implement server-side alias management, task routing or a general config-file editor.

## Decisions

### Selection is computed once per draft or saved snapshot

Keep optional provider `include` / `exclude`, omitted on save when empty. Match whole ids case-sensitively with `*` as the only wildcard, input bounds 128/256, no regex evaluation. `discoveryExcludes` removes candidates only in fallback discovery; it cannot be undone by an include. Built-ins see their catalogue subset; custom groups see compatible pool models, with effective manual-on ownership first (config order), then pattern-only owners by ordinal group name. Unsupported APIs cannot own models. Keep metadata, overrides, explicit ordering and the existing compatibility exception for duplicate explicit entries. Use effective marks, not legacy metadata, for ownership. The UI counts distinct selectable ids, not config entries. An explicitly listed id the proxy no longer serves has its own `✕ not on proxy` state: keep it visible for removal but never count or register it.

Owner decision 2 keeps first-group ownership for explicit duplicates: the owner’s config has only one custom group (`proxy`), so none of its sessions use a second group name.

Replace the server family expansion inside the shared resolver. Compute eligible local alias winners from candidates **before** requiring a row to be on: otherwise an alias would need a redundant include. A hand-on model stays on even if excluded, but that exclusion still disqualifies it *as an alias target*. A normal exclude beats include, alias selection and retention. Subject to manual-off, use the union of hand-on models, included models, current targets and eligible retained versions (the upgrade snapshot plus subsequent successful bindings). Report the cause and contributors to previews; an explicit target says `by hand`, not merely `alias`. Never register all version matches just because a family exists. Preview a proposed rule by comparing selections with and without the rule, not by counting glob hits. Do not fetch while typing.

Re-evaluate on startup (including headless cache), revalidation, periodic refresh, hub refresh and pre-pin refresh. Refresh registers the latest **saved** config, never a stale copy or unsaved draft; reject a catalogue fetched for an endpoint/key which changed in flight. Editing a connection or testing credentials is not a switch of the live namespace. Stale results from a previous connection/test cannot overwrite current UI state.

### Local definitions, registration and binding are separate

Config example: `"aliases": [{"name":"my/cheap","provider":"anthropic","pattern":"claude-haiku-*"}]`. No server write. Normalize a bare name under `latest`, reject collisions with actual providers or duplicate full names. Capture a numeric version at the star and compare integer components left to right (`6.10 > 6.2`, `5-6 > 5-5`); a qualifier in the capture is not a version. An excluded winner falls back to the next eligible match. Unresolved definitions survive edits/restarts, not as placeholder picker models. Show why: no match, invalid version, all matches excluded, or `provider off`. An explicitly disabled provider stays disabled when an alias is saved: persist the definition, register neither the alias nor its target through it, and re-evaluate after the user enables the provider. `/model` gets one provider per local prefix; copy the resolved model's capabilities/limits/cost and label the item `cheap · now claude-haiku-5-5`.

On alias selection resolve locally and pin via the existing concrete-model switch. Preserve the 30-minute stale threshold and eight-second pre-bind wait. Never dispatch a local alias string as a fallback. Before implementing a warning for a rejected default or agent request, verify whether Pi’s extension API actually exposes the rejection and alias name. Warn only on that event; without it there is no extension warning. Models and Diag still explain blocked definitions. After the one-time upgrade seed, record **successful bindings**, not every transient winner, in durable proxy-scoped state beside the caches, separate from config. A prior binding remains selectable after advancement and restart while served; turning off a kept-only row warns that resume may stop working. Stage that opt-out until Save, then ensure retention cannot resurrect it. Independent headless/interactive bindings must not overwrite one another. Refresh registers models but never switches a concrete session.

### Approved Models interaction and four-tab frame

A checked model is available in `/model`. Each provider has Rules, Aliases, then checkboxes.
Rules select families; an alias names and enables just its newest eligible match.
Space changes only this model. Press it on a marked row to clear the mark and follow rules.
Nothing changes in Pi until Save. Refresh never retargets a running session.

### Reading the list

`›` focus, not selection. Read the checkbox first, then the words: `+ rule` include, `− rule` exclude, `H on/off by hand`, `= alias-name`, `K kept`, `! not on proxy`. Unselected and unclaimed reads `no match`. Reasons can coexist; show the winning reason first, name contributors, and expand long names and matching patterns in focused detail. No color knowledge needed. Counts are distinct available / compatible served concrete ids (not local names or missing ids).

### Screens (18 lines × 80 display cells; remaining terminal rows belong to Pi)

#### Models · one list, two providers

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ ── anthropic ──────────────────────────────────────────── 2 of 3 on          │
│   Rules    + claude-opus-*                         2 matches                 │
│   Aliases  latest/opus = claude-opus-*           → claude-opus-5-5           │
│   [ ] claude-haiku-5-5                             no match                  │
│ › [x] claude-opus-4-8                            + rule                      │
│   [x] claude-opus-5-5                            + rule · = latest/opus      │
│                                                                              │
│ ── openai ─────────────────────────────────────────────── 1 of 1 on          │
│   Rules    none                                                              │
│   Aliases  latest/gpt-sol = gpt-*-sol            → gpt-6.1-sol               │
│   [x] gpt-6.1-sol                                = latest/gpt-sol            │
│                                                                              │
│ Space: turn claude-opus-4-8 off by hand.                                     │
│ Space on/off · + rule · = alias · d delete item · s save · ? help            │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Add an include rule · previously empty Rules block

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ anthropic / Rules / Add                                                      │
│   Kind        [Include]   Exclude                                            │
│   Pattern     claude-opus-*▏                                                 │
│                                                                              │
│   Matches: 2 served models. If added: 1 more checkbox on.                    │
│     claude-opus-4-8      [ ] → [x]   include                                 │
│     claude-opus-5-5      [x] → [x]   already on by latest/opus               │
│                                                                              │
│ Enter adds this pattern to the draft, not to the saved config.               │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ Tab field · ←→ kind · Enter add · Esc cancel                                 │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Add an exclude rule · normal screen as starting state

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ anthropic / Rules / Add                                                      │
│   Kind         Include   [Exclude]                                           │
│   Pattern     *5-5▏                                                          │
│                                                                              │
│   Matches: 2 served models. If added: 1 fewer checkbox on.                   │
│     claude-opus-5-5      [x] → [ ]   excluded                                │
│     claude-haiku-5-5     [ ] → [ ]   excluded                                │
│                                                                              │
│   latest/opus would move to claude-opus-4-8.                                 │
│   A running session never switches to that version on refresh.               │
│                                                                              │
│                                                                              │
│                                                                              │
│ Tab field · ←→ kind · Enter add · Esc cancel                                 │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Add an alias · no include needed

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ anthropic / Aliases / Add                                                    │
│   Name        latest/opus                                                    │
│   Pattern     claude-opus-*▏                                                 │
│                                                                              │
│   2 numeric matches. Newest eligible → claude-opus-5-5                       │
│     claude-opus-5-5      [ ] → [x]   target of latest/opus                   │
│     claude-opus-4-8      [ ] → [ ]   older match                             │
│                                                                              │
│   After save: /model gains latest/opus and the concrete 5-5 model.           │
│   Only a new alias selection follows a newer version.                        │
│                                                                              │
│                                                                              │
│                                                                              │
│ Tab field · Enter add · Esc cancel                                           │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Space once · manual off wins over include

```text
╭─ /cliproxy ────────────────────────────────────────────────────── 1 unsaved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ ── anthropic ──────────────────────────────────────────── 1 of 3 on          │
│   Rules    + claude-opus-*                         2 matches                 │
│   Aliases  latest/opus = claude-opus-*           → claude-opus-5-5           │
│   [ ] claude-haiku-5-5                             no match                  │
│ › [ ] claude-opus-4-8                            H off by hand · + rule      │
│   [x] claude-opus-5-5                            + rule · = latest/opus      │
│                                                                              │
│ ── openai ─────────────────────────────────────────────── 1 of 1 on          │
│   Rules    none                                                              │
│   Aliases  latest/gpt-sol = gpt-*-sol            → gpt-6.1-sol               │
│   [x] gpt-6.1-sol                                = latest/gpt-sol            │
│                                                                              │
│ Space: clear hand mark; include would turn this model back on.               │
│ Space follow rules · + rule · = alias · s save · ? help                      │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Space again · back to following the same rule

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ ── anthropic ──────────────────────────────────────────── 2 of 3 on          │
│   Rules    + claude-opus-*                         2 matches                 │
│   Aliases  latest/opus = claude-opus-*           → claude-opus-5-5           │
│   [ ] claude-haiku-5-5                             no match                  │
│ › [x] claude-opus-4-8                            + rule                      │
│   [x] claude-opus-5-5                            + rule · = latest/opus      │
│                                                                              │
│ ── openai ─────────────────────────────────────────────── 1 of 1 on          │
│   Rules    none                                                              │
│   Aliases  latest/gpt-sol = gpt-*-sol            → gpt-6.1-sol               │
│   [x] gpt-6.1-sol                                = latest/gpt-sol            │
│                                                                              │
│ Hand mark cleared. No changes left to save.                                  │
│ Space on/off · + rule · = alias · d delete item · s save · ? help            │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Empty provider · live catalogue, zero served candidates

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ ── anthropic ──────────────────────────────────────────── 0 of 0 on          │
│ › Rules    none                                                              │
│   Aliases  none                                                              │
│                                                                              │
│   The proxy reports no models for anthropic.                                 │
│   Add a rule or alias now for future versions; neither invents a model.      │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ + rule · = alias · r refresh · ? help                                        │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Missing id · known catalogue, saved manual on

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ ── anthropic ──────────────────────────────────────────── 0 of 0 on          │
│   Rules    none                                                              │
│   Aliases  none                                                              │
│ › [ ] claude-opus-3-0                            ! not on proxy · H on       │
│                                                                              │
│   This saved id is not served. It is not in /model or the counts.            │
│   Space clears its hand mark; it will not delete a rule or alias.            │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ Space clear mark · + rule · = alias · s save · ? help                        │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### ? · Models help

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ [x] available in /model       [ ] not available                              │
│ + rule      included by a pattern     − rule       excluded by a pattern     │
│ H by hand   manual on/off             = name       current alias target      │
│ K kept      retained for resume       ! not on proxy                         │
│ [ ] H off · + rule = off by hand despite a matching include.                 │
│                                                                              │
│ Hand beats exclude. Exclude beats include, aliases and kept versions.        │
│ An alias enables its newest eligible version only. No match = no alias.      │
│ Space: follow → opposite by hand. On a marked row: clear it and follow.      │
│ New sessions follow an alias; running sessions keep their version.           │
│                                                                              │
│ ↑↓ focus · + rule · = alias · e edit · d delete rule/alias · s save          │
│ Tab/1–4 tabs · / filter · o on only · r refresh saved connection             │
│ ? or Esc back · ↓ more help (suggested names and group commands)             │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Close with unsaved edits

```text
╭─ /cliproxy ────────────────────────────────────────────────────── 2 unsaved ─╮
│ [1 Models]   2 Usage   3 Settings   4 Diag                                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ Unsaved changes                                                              │
│                                                                              │
│   anthropic / claude-opus-4-8: follow rules → off by hand                    │
│   anthropic / Rules: add exclude *haiku*                                     │
│                                                                              │
│ Save applies both changes. Discard leaves the saved config as it was.        │
│ Esc keeps the draft open.                                                    │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ s save and close · d discard and close · Esc keep editing                    │
╰──────────────────────────────────────────────────────────────────────────────╯
```

### Keys and focus

Models is one vertically scrolling list, not a strip or a tab per provider. Keep the provider name and range in view while scrolling; the Rules and Aliases headings are focusable even when empty. ↑↓/PgUp/PgDn/Home/End navigate. `/` filters model ids, `o` shows on only; neither changes config. `N`/`D` manage custom groups (confirm removal). Settings, Usage and Diag keep their existing controls. Recovery points to **3 Settings**, **4 Diag** or the affected provider in **1 Models**.

`+` adds a rule (Kind Include/Exclude), `=` adds an alias (name and version pattern) in the focused provider. New text fields start **empty**, irrespective of cursor id. `e` edits a focused definition, `d` deletes only the focused definition, both in draft; no delete shortcut on checkboxes. Enter stages valid fields, Esc cancels. No fetch while typing. A valid zero-match definition can be saved. `?` may list applicable historical suggestions as examples only; no bulk adoption, server writes or implicit aliases. In inputs printable shortcut characters are text. Tab moves between fields there. Outside forms Tab/Shift+Tab or 1–4 change tabs. `s` saves the shared draft, `r` refreshes the saved connection, `?` explains current keys, Esc/q closes. Dirty close lists up to five changes plus overflow, redacts secrets and requires explicit save/discard; second q does not discard.

### Resolution and persistence

1. Evaluate on one catalogue + draft snapshot (same resolver for saved registration). Provider disabled, unsupported API, incompatible/not-served ids and custom ownership remain gates: a hand mark never makes the proxy serve a model. If discovery fails without matching cache, show unavailable, not an empty provider; with matching cache show age. On missing marked rows allow clearing, not invented registration. On a blocked provider do not silently enable it.
2. For each local alias consider compatible owned candidates matching its pattern; reject manual-off and **all** exclude hits, even if the concrete id is manually on. Compare numeric captures as before (6.10 > 6.2), skip nonversions. Winner enables only that id via this alias; skip a blocked newest and try the next. With no winner show `nothing matches` plus reason (e.g. all excluded), register neither a placeholder nor the whole family. A disabled provider shows `provider off`.
3. For each served concrete id: hand on/off > exclude > include OR alias winner OR kept > off. Show losing contributors, e.g. `[x] H on by hand · − rule`. An alias moving after Space or a pattern edit is a recomputed **result**, never an edit to its definition. A kept-only version remains available for running/resumed sessions while served and not blocked. Explain the resume consequence before manually opting out. Clearing the mark restores eligibility; don't erase binding history. No session rewrite or automatic switch.
4. Space on an unmarked eligible row stores the opposite of its current checkbox. Space on a marked row **always clears**, even if intervening changes mean the checkbox stays the same. Recompute the whole provider including alias fallback on each draft edit. Show the next action before pressing; starting from follow, two presses without intervening changes restore the original draft and dirty count.

### Config: one exception map, no rewritten 0.5.0 lists

Example provider fragment: `{"enabled":true,"models":["legacy-id"],"include":["claude-opus-*"],"manual":{"claude-opus-4-8":"off"}}`. The optional provider-local `manual` object uses **literal concrete ids**, not globs; values `on` and `off` are marks. No key means use the legacy default: membership in `models` means manual-on, otherwise follow. One additional value, `follow`, suppresses the implied on for a legacy list member after the user clears it. It is not a third mark. Store only deviations from that default; omit empty maps. Treat ids as data (including literal `*` and object-property-like names). No duplicate on/off lists. Leave built-in `models` order and custom `models[].id` entries and metadata intact. An id in a cleared legacy entry supplies metadata, not manual priority in selection or ownership. Previously saved legacy entries can thus be cleared without deleting context limits, costs or names. A no-edit load/save need not add a single provider key. The 0.5.0 downgrade cannot interpret these new edits.

Aliases remain local top-level `{name, provider, pattern}` entries, grouped by provider only for display. Only explicit form edits change definitions. Preserve pending migration vs owned `[]`: import effective `latest/*` names and seed every **registered** concrete provider/id from the same 0.5.0 snapshot. Nothing previously selectable and still served disappears on upgrade. Preserve retry/idempotence, proxy-scoped kept history and concrete session pins. No change to quota arithmetic, Usage layout or status line. This plan is not a release.


### Settings and Diag

Open the same Settings tab for `/cliproxy` with no usable config and for `/cliproxy-setup`; no preliminary wizard, nested setup modal or `c` shortcut. The current wizard edits endpoint, API key and provider prefix. Include the existing `refreshIntervalMinutes` (0 = off) and optional `proxy.usageKey` for the legacy sidecar. Keep the current endpoint `/v1` check, prefix slug check and key formats (literal, `$ENV`, `!cmd`, supported existing file path); preserve source expressions rather than writing resolved secrets. Mask keys even in field editing and sanitize error/test/diff text. A field error leaves input open, saved config untouched. First run explains test/save and points to Models next. Do not invent unsaved settings merely by opening the tab.

`t` tests the draft endpoint/key using a read-only catalogue request. Display progress, a redacted result or a specific repair, without applying, persisting or populating the saved connection cache. `r` is deliberately different: a refresh of saved state. Diag is a list of checks with severity, explanation under the cursor and a recovery key: endpoint, key resolution, optional usage key, catalogue freshness, effective registrations, rules, unresolved aliases, conflicts, fallback excludes and config/version. It links to Settings or the affected provider in Models for edits; it is not an editor.

### Usage and the independent status line

Current session provider first and expanded; other headers remain useful when folded. In a collapsed group identify the account with the lowest remaining percentage in any reported window, not the bound account or routing tier by default. Show that account’s own windows together (both 5h and 7d when present), with compact percentages/countdowns and shortage-only warnings. Never fill a missing window from a different account. Keep the separate Pi footer calculation unchanged. `←→` fold/open, `f` toggles all; cursor over groups and accounts. `◆` identifies the bound account; `serves new requests` identifies active routing and is not the cursor. Selected gives priority, counters, last request and routing detail; `v` exposes details for all and includes disabled accounts. In a shortage show multiplier and exhaustion clock; no `0.7x`, `lasts` or `pace: collecting` in normal rows. Keep existing aggregation precedence, durations and tested half-width budget for the Pi status line, independent of the hub's bottom key hints.

## Risks / Trade-offs

A version-like date is numeric and can sort above a short version; expose candidates rather than pretending to understand release channels. Migration deliberately retains the concrete registration set at upgrade, including family-only versions without a recorded binding. This may keep unused versions, but avoids guessing which belonged to old sessions. It does not enable subsequent unseen family members. Protect explicit models and never rewrite session files. A missing model cannot be made resumable by a UI label. Multiple concurrent sessions make stale writes and cross-proxy binding leakage important regression cases.

## Migration Plan

1. Distinguish no config (initialize `aliases: []` on first save), an existing legacy config without the key (pending), and a present collection including `[]` (already owned). An unrelated save while pending must not prematurely stamp `[]`.
2. For a pending upgrade, wait for usable live legacy catalogue evidence. Compute what 0.5.0 actually exposed under the old config, including disabled/colliding providers; import every effective alias under its old name and concrete registration provider. For the eight historical suggestions use the known local family globs. For other names preserve a supplied pattern in the local version-glob grammar; do not execute or translate a server regex. If the pattern is missing or invalid, use the exact concrete id as the pattern and name the fallback in the migration notice. From the same 0.5.0 registration snapshot, seed binding history with **every then-registered concrete provider/id**, not synthetic alias rows and not every id merely present in the catalogue. A formerly auto-enabled model with no other selection reason reads `kept` and remains available for resume while served and not turned off. Do not invent an alias binding or scan session files. Import the effective aliases and seed retention as one idempotent migration; mark it complete only when both are durable, including on retry after a partial write.
3. Notify with the imported count and `/cliproxy → Models → provider’s Aliases block`. A deleted local alias stays deleted; a matching suggestion may reappear. Never re-seed from the bridge on refresh. Downgrading loses local alias semantics; keep a backup before running a version that does not preserve new keys.

Deleting a custom group leaves its alias definitions in an unavailable-provider block in Models, where they can be edited or explicitly deleted, including after restart.
