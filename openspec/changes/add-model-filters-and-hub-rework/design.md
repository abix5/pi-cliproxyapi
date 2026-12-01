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

Replace the server family expansion inside the shared resolver. Compute eligible local alias winners from candidates **before** requiring a row to be on: otherwise an alias would need a redundant include. A hand-on model stays on even if excluded, but that exclusion still disqualifies it *as an alias target*. A normal exclude beats include, alias selection and retention. Subject to excludes, use the union of hand-on models, included models, current targets and eligible retained versions (the upgrade snapshot plus subsequent successful bindings). Report the cause and contributors to previews; an explicit target says `by hand`, not merely `alias`. Never register all version matches just because a family exists. Preview a proposed rule by comparing selections with and without the rule, not by counting glob hits. Do not fetch while typing.

Re-evaluate on startup (including headless cache), revalidation, periodic refresh, hub refresh and pre-pin refresh. Refresh registers the latest **saved** config, never a stale copy or unsaved draft; reject a catalogue fetched for an endpoint/key which changed in flight. Editing a connection or testing credentials is not a switch of the live namespace. Stale results from a previous connection/test cannot overwrite current UI state.

### Local definitions, registration and binding are separate

Config example: `"aliases": [{"name":"my/cheap","provider":"anthropic","pattern":"claude-haiku-*"}]`. No server write. Normalize a bare name under `latest`, reject collisions with actual providers or duplicate full names. Capture a numeric version at the star and compare integer components left to right (`6.10 > 6.2`, `5-6 > 5-5`); a qualifier in the capture is not a version. An excluded winner falls back to the next eligible match. Unresolved definitions survive edits/restarts, not as placeholder picker models. Show why: no match, invalid version, all matches excluded, or `provider off`. An explicitly disabled provider stays disabled when an alias is saved: persist the definition, register neither the alias nor its target through it, and re-evaluate after the user enables the provider. `/model` gets one provider per local prefix; copy the resolved model's capabilities/limits/cost and label the item `cheap · now claude-haiku-5-5`.

On alias selection resolve locally and pin via the existing concrete-model switch. Preserve the 30-minute stale threshold and eight-second pre-bind wait. Never dispatch a local alias string as a fallback. Before implementing a warning for a rejected default or agent request, verify whether Pi’s extension API actually exposes the rejection and alias name. Warn only on that event; without it there is no extension warning. Models and Diag still explain blocked definitions. After the one-time upgrade seed, record **successful bindings**, not every transient winner, in durable proxy-scoped state beside the caches, separate from config. A prior binding remains selectable after advancement and restart while served; excluding a kept-only version may stop a session from resuming; Space on it explains that an exclude rule drops it. Stage that exclude until Save, then ensure retention cannot resurrect it. Independent headless/interactive bindings must not overwrite one another. Refresh registers models but never switches a concrete session.

### Hub UI rework (owner feedback 2026-12-01)

The owner rejected the previous Models screen: no icons, almost no colour, clipped status text at 80 columns, aliases mixed into every provider block, and a full-screen rule form with prose ("Matches: 0 served models. If added: no net checkbox change."). The rework keeps the resolver, config and migration untouched and replaces only the presentation and editors:

- **Five tabs**: 1 Models, 2 Aliases, 3 Usage, 4 Settings, 5 Diag. Aliases leave Models entirely.
- **Icons, not words**, coloured through Pi's theme tokens (`success`, `error`, `warning`, `muted`, `dim`, `accent`). The state circle comes first and reads by colour **and** shape (round 4, no emoji): `◉` accent = on by hand mark, `●` success = on by a rule, alias or kept session, `○` dim = off. Shape is the NO_COLOR / monochrome fallback. Then the causes: `⊕ pattern` include, `⊖ pattern` exclude (dimmed when a hand mark beats it), `← alias` the alias that picks this model, `⟲ kept · a running session uses it`, `⚠ not on proxy`, `⊘ gate`; a dim `manual` appears only when the hand mark is the row's only reason or the proxy/gate ignores it. No cause = follows rules, none match. `❯` (accent) is the cursor on every tab.
- **Key caps** (round 4): every footer — tabs, rule line, alias form, help, unsaved modal — is one line of `cap label` pairs. The cap is Pi's `inverse` of ` key ` in the accent colour, bold; a theme without inverse output (plain tests, NO_COLOR) draws `[key]` instead, same width. Labels are dim. Tab hints come first, then `s` save (when dirty), `q` close, `?` help; at narrow widths hints are dropped from the lowest priority up and `?` is never dropped.
- **Rules are a block of their own** under the provider header: the first rule line carries a dim `rules` label, rules are indented under it with their match counts, and a thin dim divider (`╶────`) closes the block before the models. The header names the rule count (`2 rules · 4/5 on`) or says `no rules`; a provider without rules has no block (owner feedback 2026-12-01, round 2).
- **Rule rows** read `rules  ⊕ claude-*   5 models`. `+` / `-` anywhere in a provider open one inline line there; matching rows are highlighted with `▌` and drawn with the state they will have; `Tab` flips include/exclude; `Enter` stages, `Esc` drops. `e`/`d` edit/delete a focused rule. Errors are one short `✗` phrase.
- **Space** toggles the focused model's hand mark (`◉`), independently of its rules, aliases and retention (owner feedback 2026-12-01, round 3): add if absent, remove if present. The mark is on only: on if hand-marked OR (include/alias/kept and not excluded); an exclude never turns a hand-marked model off. The row lists every reason side by side, e.g. `◉ claude-opus-5-5  ⊕ claude-*  ← latest/opus`, with an overridden exclude dimmed. Space never touches rules or aliases. Space/Enter on a header folds it, `←`/`→` fold/open.
- When the focused row's cause is cut at the right edge, one dim `↳` line under the list spells it out in full.
- The tab bar always shows `N models · M aliases`, or `on save: ±N model ±M alias` when dirty; `?` is a compact icon legend + keys.

Screens below are the 80×24 render fixtures (`tests/fixtures/hub/*.txt`), plain text without colour, so key caps show their `[key]` fallback and `◉`/`●`/`○` show only their shape.

#### Models · rules block per provider, then models

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag      3 models · 2 aliases │
├──────────────────────────────────────────────────────────────────────────────┤
│   ▾ anthropic ────────────────────────────────────────────── 1 rule · 2/3 on │
│    rules  ⊕ claude-opus-*                                           2 models │
│    ╶──────────────────────────────────────────────────────────────────────── │
│   ○ claude-haiku-5-5                                                         │
│ ❯ ● claude-opus-4-8   ⊕ claude-opus-*                                        │
│   ● claude-opus-5-5   ⊕ claude-opus-*  ← latest/opus                         │
│   ▾ openai ─────────────────────────────────────────────── no rules · 1/1 on │
│   ● gpt-6.1-sol       ← latest/gpt-sol                                       │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [space] mark  [+] include  [-] exclude  [q] close  [?] help                  │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### `+` include rule typed inline

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag      2 models · 2 aliases │
├──────────────────────────────────────────────────────────────────────────────┤
│   ▾ anthropic ──────────────────────────────────────────── no rules · 2/3 on │
│ ▸  rules  ⊕ claude-opus-*▏                                         2 matches │
│    ╶──────────────────────────────────────────────────────────────────────── │
│   ○ claude-haiku-5-5                                                         │
│ ▌ ● claude-opus-4-8   ⊕ claude-opus-*                                        │
│ ▌ ● claude-opus-5-5   ⊕ claude-opus-*  ← latest/opus                         │
│   ▾ openai ─────────────────────────────────────────────── no rules · 1/1 on │
│   ● gpt-6.1-sol       ← latest/gpt-sol                                       │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [↵] add  [tab] include/exclude  [esc] cancel                                 │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### `-` exclude rule typed inline

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag      3 models · 2 aliases │
├──────────────────────────────────────────────────────────────────────────────┤
│   ▾ anthropic ────────────────────────────────────────────── 1 rule · 1/3 on │
│    rules  ⊕ claude-opus-*                                           2 models │
│ ▸         ⊖ *5-5▏                                                  2 matches │
│    ╶──────────────────────────────────────────────────────────────────────── │
│ ▌ ○ claude-haiku-5-5  ⊖ *5-5                                                 │
│   ● claude-opus-4-8   ⊕ claude-opus-*  ← latest/opus                         │
│ ▌ ○ claude-opus-5-5   ⊖ *5-5                                                 │
│   ▾ openai ─────────────────────────────────────────────── no rules · 1/1 on │
│   ● gpt-6.1-sol       ← latest/gpt-sol                                       │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [↵] add  [tab] include/exclude  [esc] cancel                                 │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Space on an off model · hand mark ◉

```text
╭─ /cliproxy ────────────────────────────────────────────────────── 1 unsaved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag            save: +1 model │
├──────────────────────────────────────────────────────────────────────────────┤
│   ▾ anthropic ────────────────────────────────────────────── 1 rule · 3/3 on │
│    rules  ⊕ claude-opus-*                                           2 models │
│    ╶──────────────────────────────────────────────────────────────────────── │
│ ❯ ◉ claude-haiku-5-5  manual                                                 │
│   ● claude-opus-4-8   ⊕ claude-opus-*                                        │
│   ● claude-opus-5-5   ⊕ claude-opus-*  ← latest/opus                         │
│   ▾ openai ─────────────────────────────────────────────── no rules · 1/1 on │
│   ● gpt-6.1-sol       ← latest/gpt-sol                                       │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [space] unmark  [+] include  [-] exclude  [s] save  [q] close  [?] help      │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Space on an include-on model · ◉ beside the rule

```text
╭─ /cliproxy ────────────────────────────────────────────────────── 1 unsaved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag           save: no change │
├──────────────────────────────────────────────────────────────────────────────┤
│   ▾ anthropic ────────────────────────────────────────────── 1 rule · 2/3 on │
│    rules  ⊕ claude-opus-*                                           2 models │
│    ╶──────────────────────────────────────────────────────────────────────── │
│   ○ claude-haiku-5-5                                                         │
│ ❯ ◉ claude-opus-4-8   ⊕ claude-opus-*                                        │
│   ● claude-opus-5-5   ⊕ claude-opus-*  ← latest/opus                         │
│   ▾ openai ─────────────────────────────────────────────── no rules · 1/1 on │
│   ● gpt-6.1-sol       ← latest/gpt-sol                                       │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [space] unmark  [+] include  [-] exclude  [s] save  [q] close  [?] help      │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Missing id · saved hand mark, not on proxy

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag       /model: nothing yet │
├──────────────────────────────────────────────────────────────────────────────┤
│   ▾ anthropic ──────────────────────────────────────────── no rules · 0/0 on │
│ ❯ ○ claude-opus-3-0  manual  ⚠ not on proxy                                  │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [space] unmark  [+] include  [-] exclude  [q] close  [?] help                │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### ? · Models circles, reasons and keys

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag      3 models · 2 aliases │
├──────────────────────────────────────────────────────────────────────────────┤
│ Circles                              Keys                                    │
│  ◉ on by hand (space)                space  hand mark on / off               │
│  ● on by a rule, alias or kept       + -    add include / exclude rule       │
│  ○ off                               e d    edit / delete focused rule       │
│ Reasons                              ←→     fold / open provider             │
│  ⊕ include       ⊖ exclude           / o    filter · on only                 │
│  ← alias         ⟲ kept              N D    new / delete custom group        │
│  ⚠ not on proxy  ⊘ blocked           1-5 tabs · s save · r refresh · q close │
│                                                                              │
│ Rules are globs: claude-* turns every Claude on, *haiku* keeps Haiku off.    │
│ A hand mark ◉ is independent of rules and keeps a model on even if excluded. │
│                                                                              │
│                                                                              │
│ [esc] back                                                                   │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Close with unsaved edits

```text
╭─ /cliproxy ────────────────────────────────────────────────────── 2 unsaved ─╮
│ [1 Models]  2 Aliases  3 Usage  4 Settings  5 Diag            save: +1 model │
├──────────────────────────────────────────────────────────────────────────────┤
│ Unsaved changes                                                              │
│                                                                              │
│   anthropic / claude-haiku-5-5: follow rules → on by hand                    │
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
│ [s] save and close  [d] discard and close  [esc] keep editing                │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Aliases tab

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ 1 Models  [2 Aliases]  3 Usage  4 Settings  5 Diag      3 models · 2 aliases │
├──────────────────────────────────────────────────────────────────────────────┤
│    alias           model now                      pattern        provider    │
│ ❯  latest/opus     → claude-opus-5-5              claude-opus-*  anthropic   │
│    latest/gpt-sol  → gpt-6.1-sol                  gpt-*-sol      openai      │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [a] add  [e] edit  [d] delete  [q] close  [?] help                           │
╰──────────────────────────────────────────────────────────────────────────────╯
```

#### Aliases · add form

```text
╭─ /cliproxy ────────────────────────────────────────────────────────── saved ─╮
│ 1 Models  [2 Aliases]  3 Usage  4 Settings  5 Diag         1 model · 1 alias │
├──────────────────────────────────────────────────────────────────────────────┤
│    alias           model now                          pattern    provider    │
│    latest/gpt-sol  → gpt-6.1-sol                      gpt-*-sol  openai      │
│                                                                              │
│── new alias ─────────────────────────────────────────────────────────────────│
│   name      latest/opus                                                      │
│   pattern   claude-opus-*▏                                                   │
│   provider  anthropic (auto)                                                 │
│   → claude-opus-5-5                                                          │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│ [↵] add  [tab] next  [esc] cancel                                            │
╰──────────────────────────────────────────────────────────────────────────────╯
```

### Keys and focus

Models is one vertically scrolling list; the provider header stays pinned when its rows scroll. ↑↓/k/j, PgUp/PgDn, Home/End move over headers, rules and models. `/` filters ids, `o` shows on only; neither changes config. `N`/`D` manage custom groups (removal is confirmed). `+`/`-` open the inline rule line for the focused provider with an empty pattern; `e`/`d` edit/delete the focused rule; `d` is never a model-row action. While typing, printable keys are text, `Tab` flips the rule kind, `Enter` stages valid input, `Esc` cancels; no fetch while typing. A valid zero-match rule can stage.

Aliases tab: ↑↓ move, `a` add, `e`/Enter edit, `d` delete. The form has name, pattern and provider; `Tab`/`Shift+Tab` move between them; the provider follows the pattern (first provider serving a match) until `←`/`→` choose one. The last line shows `→ target`, `⚠ status · nothing to pick yet`, or `✗ validation error`. Invalid names, collisions and malformed patterns cannot stage; valid unresolved definitions can. An empty tab suggests one well-known example as text only.

Outside text entry Tab/Shift+Tab or 1–5 change tabs, `s` saves the shared draft, `r` refreshes the saved connection, `?` shows the current tab's legend, Esc/q closes. Dirty close lists up to five changes plus overflow, redacts secrets and requires explicit save/discard; a second q does not discard. Recovery points to **4 Settings**, **5 Diag**, the affected provider in **1 Models**, or the alias in **2 Aliases**.

### Resolution and persistence

1. Evaluate on one catalogue + draft snapshot (same resolver for saved registration). Provider disabled, unsupported API, incompatible/not-served ids and custom ownership remain gates: a hand mark never makes the proxy serve a model. If discovery fails without matching cache, show unavailable, not an empty provider; with matching cache show age. On missing marked rows allow clearing, not invented registration. On a blocked provider do not silently enable it.
2. For each local alias consider compatible owned candidates matching its pattern; reject **all** exclude hits, even if the concrete id is manually on. Compare numeric captures as before (6.10 > 6.2), skip nonversions. Winner enables only that id via this alias; skip a blocked newest and try the next. With no winner show `nothing matches` plus reason (e.g. all excluded), register neither a placeholder nor the whole family. A disabled provider shows `provider off`.
3. For each served concrete id: hand mark (on) > exclude > include OR alias winner OR kept > off. There is no hand-off; only rules turn models off. Show losing contributors, e.g. `◉ id  ⊖ *opus*`. An alias moving after Space or a pattern edit is a recomputed **result**, never an edit to its definition. A kept-only version remains available for running/resumed sessions while served and not blocked. Explain the resume consequence before manually opting out. Clearing the mark restores eligibility; don't erase binding history. No session rewrite or automatic switch.
4. Space on an unmarked eligible row stores a hand mark (`on`), whatever its current state; Space on a marked row **always clears** it. Recompute the whole provider including alias fallback on each draft edit; two presses restore the original draft, dirty count and saved bytes.

### Config: one exception map, no rewritten 0.5.0 lists

Example provider fragment: `{"enabled":true,"models":["legacy-id"],"include":["claude-opus-*"],"manual":{"claude-opus-3-0":"on"}}`. The optional provider-local `manual` object uses **literal concrete ids**, not globs; the only mark is `on` (a pin). An `off` value written by an earlier 0.6.0 preview is read as `follow` and dropped or rewritten on save; other keys are kept. No key means use the legacy default: membership in `models` means manual-on, otherwise follow. One additional value, `follow`, suppresses the implied on for a legacy list member after the user clears it. It is not a third mark. Store only deviations from that default; omit empty maps. Treat ids as data (including literal `*` and object-property-like names). No separate off list. Leave built-in `models` order and custom `models[].id` entries and metadata intact. An id in a cleared legacy entry supplies metadata, not manual priority in selection or ownership. Previously saved legacy entries can thus be cleared without deleting context limits, costs or names. A no-edit load/save need not add a single provider key. The 0.5.0 downgrade cannot interpret these new edits.

Aliases remain local top-level `{name, provider, pattern}` entries, grouped by provider only for display. Only explicit form edits change definitions. Preserve pending migration vs owned `[]`: import effective `latest/*` names and seed every **registered** concrete provider/id from the same 0.5.0 snapshot. Nothing previously selectable and still served disappears on upgrade. Preserve retry/idempotence, proxy-scoped kept history and concrete session pins. No change to quota arithmetic, Usage layout or status line. This plan is not a release.


### Settings and Diag

Open the same Settings tab for `/cliproxy` with no usable config and for `/cliproxy-setup`; no preliminary wizard, nested setup modal or `c` shortcut. The current wizard edits endpoint, API key and provider prefix. Include the existing `refreshIntervalMinutes` (0 = off) and optional `proxy.usageKey` for the legacy sidecar. Keep the current endpoint `/v1` check, prefix slug check and key formats (literal, `$ENV`, `!cmd`, supported existing file path); preserve source expressions rather than writing resolved secrets. Mask keys even in field editing and sanitize error/test/diff text. A field error leaves input open, saved config untouched. First run explains test/save and points to Models next. Do not invent unsaved settings merely by opening the tab.

`t` tests the draft endpoint/key using a read-only catalogue request. Display progress, a redacted result or a specific repair, without applying, persisting or populating the saved connection cache. `r` is deliberately different: a refresh of saved state. Diag is a list of checks with severity, explanation under the cursor and a recovery key: endpoint, key resolution, optional usage key, catalogue freshness, effective registrations, rules, unresolved aliases, conflicts, fallback excludes and config/version. It links to Settings, the affected provider in Models, or the alias on the Aliases tab for edits; it is not an editor.

### Usage and the independent status line

Current session provider first and expanded; other headers remain useful when folded. In a collapsed group identify the account with the lowest remaining percentage in any reported window, not the bound account or routing tier by default. Show that account’s own windows together (both 5h and 7d when present), with compact percentages/countdowns and shortage-only warnings. Never fill a missing window from a different account. Keep the separate Pi footer calculation unchanged. `←→` fold/open, `f` toggles all; cursor over groups and accounts. `◆` identifies the bound account; `serves new requests` identifies active routing and is not the cursor. Selected gives priority, counters, last request and routing detail; `v` exposes details for all and includes disabled accounts. In a shortage show multiplier and exhaustion clock; no `0.7x`, `lasts` or `pace: collecting` in normal rows. Keep existing aggregation precedence, durations and tested half-width budget for the Pi status line, independent of the hub's bottom key hints.

## Risks / Trade-offs

A version-like date is numeric and can sort above a short version; expose candidates rather than pretending to understand release channels. Migration deliberately retains the concrete registration set at upgrade, including family-only versions without a recorded binding. This may keep unused versions, but avoids guessing which belonged to old sessions. It does not enable subsequent unseen family members. Protect explicit models and never rewrite session files. A missing model cannot be made resumable by a UI label. Multiple concurrent sessions make stale writes and cross-proxy binding leakage important regression cases.

## Migration Plan

1. Distinguish no config (initialize `aliases: []` on first save), an existing legacy config without the key (pending), and a present collection including `[]` (already owned). An unrelated save while pending must not prematurely stamp `[]`.
2. For a pending upgrade, wait for usable live legacy catalogue evidence. Compute what 0.5.0 actually exposed under the old config, including disabled/colliding providers; import every effective alias under its old name and concrete registration provider. For the eight historical suggestions use the known local family globs. For other names preserve a supplied pattern in the local version-glob grammar; do not execute or translate a server regex. If the pattern is missing or invalid, use the exact concrete id as the pattern and name the fallback in the migration notice. From the same 0.5.0 registration snapshot, seed binding history with **every then-registered concrete provider/id**, not synthetic alias rows and not every id merely present in the catalogue. A formerly auto-enabled model with no other selection reason reads `kept` and remains available for resume while served and not turned off. Do not invent an alias binding or scan session files. Import the effective aliases and seed retention as one idempotent migration; mark it complete only when both are durable, including on retry after a partial write.
3. Notify with the imported count and `/cliproxy → 2 Aliases`. A deleted local alias stays deleted; a matching suggestion may reappear. Never re-seed from the bridge on refresh. Downgrading loses local alias semantics; keep a backup before running a version that does not preserve new keys.

Deleting a custom group leaves its alias definitions on the Aliases tab, marked `⚠ unavailable`, where they can be edited or explicitly deleted, including after restart.
