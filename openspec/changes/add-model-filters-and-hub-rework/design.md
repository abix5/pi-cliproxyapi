# Design

## Context

See `proposal.md` for the motivation. The facts below were read from the code at
`4f0d39f` (0.5.0) and shape the approach.

How models are selected today:

- `builtinProviders.<name>` is `{ enabled, apiOverride?, models: string[] }`; `apply.ts`
  registers each listed id the proxy serves (metadata from the pi-ai catalogue, else from
  the proxy), plus `autoAllowedModels(...)` — versions of an alias family the list already
  contains. A disabled provider or an empty list is skipped.
- `customProviders.<slug>` is `{ api, models: CustomProviderModelConfig[] }`; listed ids the
  proxy serves are registered with metadata from the entry, then the custom pool, then
  defaults. The hub keeps a pool model in at most one group (`claimedBy`).
- `normalizeConfig` passes provider objects through untouched, so unknown keys survive a
  load/save round trip — but `attachModel` rebuilds a built-in entry from three known
  fields and would drop any other key.
- Selection happens in `applyAll(pi, cfg, discovery)`, which runs at startup (cached
  catalogue, then background revalidation), on hub refresh and save, on the optional
  periodic refresh (`refreshIntervalMinutes`, default 0) and on the revalidation before an
  alias pin. The discovery cache stores the catalogue, not the selection.

What `discoveryExcludes` does today:

- It is a top-level list (default `["*:*"]`) used in exactly one place:
  `classifyLocally` in `fetch-models.ts`, i.e. only when the catalogue is built from the
  plain `/v1/models` listing. On the bridge path the server applies its own excludes and
  the client list is not consulted (`serverDiscoveryExcludes` is stored but unused).
- `isExcluded` (`compat.ts`) turns each `*` into `.*` inside a `RegExp`. Several stars
  against a long id backtrack polynomially; 0.5.0 already established for alias patterns
  that catalogue- or user-supplied patterns are not run as regexps on Pi's event loop.

What the hub does today:

- `hub.ts` clamps `inner` to at least 72 and the Models view to at least 70 columns;
  `frame()` truncates body lines but `drawBottom` never truncates the footer. Measured: the
  Models hint (59 cells) plus the global badge (50) plus corners is 112 cells, Usage is 89 —
  both overflow an 80-column frame. The status header is about 102 cells with an unsaved
  draft, so `pad()` clips the save state, which sits last.
- `/cliproxy` returns after a notification when discovery fails; Usage and Diagnostics are
  unreachable exactly when they are needed.
- `q` discards the draft without a word.
- The Usage tab prints `▌ provider` headings but has no summary, no collapse, a four-line
  legend at the bottom, and wraps verbose errors at 88 characters regardless of width.
- Pi joins all extension statuses on one footer line and truncates it from the right
  (`footer.js`); our key `0quota` sorts first, so a long quota segment pushes the other
  extensions' statuses off a narrow terminal, and below its own width it is cut mid-window.

## Goals / Non-Goals

**Goals:**

- One description of "which models" that survives new versions: patterns evaluated on
  every catalogue apply.
- Zero behaviour change for a config without patterns, and no config rewrite.
- The preview in the hub and the actual registration can never disagree.
- A hub that fits 80×24 and explains every state.

**Non-Goals:**

- Automatic model routing or a task classifier — a separate future Pi plugin.
- Any bridge or contract change; server-side filtering.
- A default pattern, a migration of explicit lists into patterns, or deprecating
  `discoveryExcludes`.
- Matching on anything but the model id (owner, API, capabilities).
- A richer pattern language (`?`, character classes, `**`, negation, regexps).
- Changing the refresh cadence or adding notifications when a new model is picked up.
- Russian UI strings (durations keep the approved `д`/`ч` suffixes).

## Decisions

### D1. Config shape: flat `include` / `exclude` next to `models`

```jsonc
"builtinProviders": {
  "anthropic": {
    "enabled": true,
    "models": ["claude-haiku-5-5"],          // unchanged; may be empty when include is set
    "include": ["claude-opus-*", "claude-sonnet-*"],
    "exclude": ["*-preview"]
  }
},
"customProviders": {
  "corp-glm": { "api": "openai-completions", "models": [], "include": ["glm-*"] }
}
```

Both keys are optional on both provider kinds. Patterns are normalised on load (trim,
dedupe, drop invalid entries with one warning each). On save the keys are written only
when non-empty, and every mutation helper preserves them (`attachModel` spreads the entry
instead of rebuilding it). `detachModel` keeps a built-in provider enabled while it still
has an include pattern.

*Alternatives.* Patterns inside `models` — rejected: for custom groups `models` holds
objects, 0.5.0 would read `claude-opus-*` as a literal id, and "explicit list keeps working
unchanged" is easiest to guarantee when the list is not reinterpreted. A nested
`filter: { include, exclude }` — no benefit over two flat keys. A single global filter —
rejected by the owner decision (per provider) and because built-in and custom candidates
differ.

### D2. Grammar: `*` only, whole-id, case-sensitive, matched without `RegExp`

A new pure module `src/model-filter.ts` exports the matcher: the classic two-pointer glob
walk that remembers the last `*` and retries from there, which is bounded by
`pattern length × id length` and cannot blow up. Limits: pattern ≤ 128 characters, id ≤ 256
(the same id limit the alias family matcher uses). `*` crosses `/`, `:` and `.` because
model ids are flat strings, not paths (`openrouter/deepseek-chat`, `gemini-3:free`).

*Alternatives.* Translating to a regexp as `isExcluded` does — rejected, see Context.
Case-insensitive matching — friendlier for hand-edited configs, but `discoveryExcludes` is
case-sensitive and one grammar for both lists is worth more; the live preview and the
Diagnostics "0 matches" warning catch case mistakes at once (see Open Questions).

### D3. Precedence: explicit list > `exclude` > `include`; the family rule honours `exclude`

```text
on  =  explicit ∪ ((include-matches ∪ alias-family versions) − exclude-matches)
```

An explicitly listed id is the most specific statement the user can make, so no pattern
overrides it. This also gives the hub a single "flip" key with an always-available edit:
turning on a model that a wildcard exclude hides means pinning it; turning off a model a
pattern selects means excluding its exact id; no user-written pattern is ever rewritten.
The alias family rule from 0.5.0 takes the filtered selection (explicit plus include
matches) as its "whitelist" and its additions pass through `exclude`, so "never register
previews" holds for `latest/*` targets too. An alias whose target ends up excluded is not
registered — the client cannot ask the bridge for the second-newest.

*Alternative.* `exclude` beats everything, the explicit list included: simpler to state,
but then "pin this model" in the hub can silently do nothing and the user has to edit or
delete a pattern to get one model back (see Open Questions).

### D4. One resolver feeds registration, the preview and Diagnostics

`model-filter.ts` also exports a pure resolver:

```text
resolveSelection(cfg, discovery) → Map<providerKey, Row[]>
Row = { id, on: boolean, reason: "pinned" | "include" | "family" | "exclude"
        | "other-group" | "api-mismatch" | "not-on-proxy" | "unsupported-api" | "none",
        by?: string }
```

`apply.ts` registers the `on` rows (explicit in config order, then pattern matches in
catalogue order, then family versions — so a config without patterns yields the 0.5.0 order
exactly). The Models tab renders all rows. The live preview calls the same resolver on a
copy of the draft with the half-typed pattern appended and diffs the two results. The
Diagnostics report counts from the same rows. Catalogues hold at most a few hundred ids, so
resolving on every keystroke is cheap.

*Alternative.* Let the hub compute its own preview — rejected: two implementations of the
precedence rules drift, and the spec requires preview and registration to agree.

### D5. Candidates and ownership

- Built-in provider: candidates are the models the catalogue lists under that provider.
  Patterns never reach into the custom pool or another provider.
- Custom group: candidates are custom-pool models whose suggested API is compatible with
  the group's API (`apiCompatible`, where the two OpenAI APIs count as compatible).
  Explicit attachment of a mismatching model stays possible with the existing `⚠`; a
  pattern must not register a model that would fail on first use.
- A model has one owner among the custom groups: an explicit listing beats any pattern;
  among pattern-only matches of a pool model the group whose name sorts first wins. The
  loser shows `in <group>` in the hub and is named in Diagnostics. Ownership covers every
  id a custom group lists explicitly, not only custom-pool models (an id the catalogue
  lists only under a built-in provider is owned the same way). A group whose API cannot be
  registered owns nothing; its rows read `unsupported API` instead of `in <group>`.
- Listed explicitly in two groups (owner decision 2026-11-30): the first group in config
  order that can register owns it; the other group's row is off `in <group>`, exactly like
  pattern ownership, and flipping it there moves the listing (the existing "take a model
  from another group" action). This applies with or without patterns, so it is the one
  deliberate difference from 0.5.0, which registered such a model under both groups. Config
  order here, unlike the name order for pattern ties, keeps a hand-written duplicate where
  the user wrote it first; the hub never creates such duplicates (pinning is exclusive).
  Within one provider's explicit list a duplicate entry is sent as 0.5.0 sent it (each
  entry with its own metadata) when the config has no pattern, and once when it has one;
  the hub shows and counts it once. This is a narrow 0.5.0 compatibility exception to
  "registered at most once per provider", stated as such in the model-filters delta.

*Alternative.* Config order as the tie-break for pattern-only matches — rejected: JSON object order is fragile under
hand edits and tools, and the hub already lists groups by name. Registering the model under
every matching group — rejected: breaks the exclusive-pool invariant the hub and the alias
target lookup rely on.

### D6. `discoveryExcludes` stays, and comes first

```text
/v1/models listing ──discoveryExcludes──┐
                                        ├──▶ catalogue ──per provider: D3──▶ registered
bridge catalogue (server-side excludes)─┘
```

`discoveryExcludes` answers "which ids exist at all when we classify the listing
ourselves" (the default `*:*` drops every id that contains a colon); provider filters answer
"which of the existing ids does this provider register". They are different stages, so
there is nothing to merge: an id `discoveryExcludes` removed is not a candidate and no
`include` can bring it back; a provider's `exclude` is local to that provider. The key is
neither deprecated nor rewritten, its default is unchanged, and it is still not applied on
the bridge path. The only code change is that `isExcluded` delegates to the D2 matcher —
same grammar, same results (regression test on `*:*`), no regexp. Diagnostics shows the
configured list and whether it was applied to the current catalogue.

*Owner decision (2026-11-30): the glob grammar wins over byte-for-byte 0.5.0 results.*
Outside the `*`-only patterns real configs use (`*:*`, `lproxy/*`), the 0.5.0 RegExp and
the D2 matcher disagree in three edge cases: `?` was an unescaped regexp quantifier and is
now a literal; ids longer than 256 characters and patterns longer than 128 characters were
applied and now never match (so an over-long id is kept in the fallback catalogue). These
follow the D2 grammar and are accepted; known user configs are unaffected.

*Alternatives.* Deprecate it in favour of a global `exclude` — a breaking rename for no
gain. Apply it on the bridge path too — a behaviour change for existing users (ids with
`:` that the bridge lists would disappear).

### D7. When patterns are evaluated

Inside `applyAll`, every time. No new timer, no new cache, no change to
`refreshIntervalMinutes` (default 0). A new version of an included family therefore
appears at the next Pi start (through the background revalidation), on a
hub refresh, on the periodic refresh when configured, and on the revalidation that
precedes an alias pin when the catalogue is older than 30 minutes. Headless children
evaluate the patterns against the cached catalogue, off the network, as they do for
explicit lists. Newly selected ids are logged at info level; there is no UI notification.

*Decision (R5, 2026-11-30).* When the proxy endpoint or key change while a refresh is in flight, its result is not applied (the catalogue belongs to the old credentials); the next refresh picks it up.

### D8. Sessions are not touched

No filter code path calls `pi.setModel`. `registerAliasPin` and the resume behaviour are
unchanged. A glob such as `claude-opus-*` registers every served version, so a session
pinned to an older version keeps resolving for as long as the proxy serves it — a stronger
guarantee than the family floor rule gives explicit-list users. If the user adds an
`exclude` that removes a session's model, that session loses its model exactly as it does
today when the id is deleted from the list.

### D9. Hub shell

- **Width.** The hard minimums (72/70) go; every helper takes the real width. One guard in
  `hub.ts`: below 60 columns render the too-narrow notice. Height keeps the existing
  16–38 frame clamp, which is 18 rows on a 24-row terminal.
- **Status header.** Items carry a priority: state (first, never dropped), counts,
  endpoint (shortened from the left, then dropped), key check. Counts come from the
  resolver, so they include pattern matches.
- **Footer.** Views return `hints(): { key, label, priority }[]` instead of a ready
  string, and a flag when a text input owns the keyboard. `frame()` receives a fitted
  footer: mandatory `? keys` and `q close` (plus `s save` while unsaved) on the right, then
  view hints by priority on the left, then optional globals (`r refresh`, `e setup`,
  `1-3 tab`) while they fit. `drawBottom` truncates as a last resort so the border can
  never exceed the frame again.
- **Key reference.** `?` swaps the body for a generated reference built from each view's
  full hint list plus a per-view marker legend; any key returns, except that a reference
  taller than the body scrolls with the arrow and page keys (its first line and the footer
  then say `↑↓ scroll · any other key returns`). Views handle input first,
  so `?` and `q` typed into a pattern or filter stay literal characters.
- **States.** One helper renders `empty(reason)`, `loading(what)` and
  `error(message, recoveryHint)` lines so all tabs look alike.
- **Discovery failure.** `/cliproxy` falls back to `readDiscoveryCache(...)`, else to an
  empty catalogue carrying the error; the hub tracks `live | cache(age) | error(message)`
  and shows it in the header; `r` retries.
- **Unsaved guard.** The first close with a dirty draft sets a warning flash and arms a
  flag; the second close discards. Any other key disarms it.
- **Refresh with unsaved edits (owner decision 2026-11-30).** `r` fetches a fresh
  catalogue, re-renders the draft against it, and registers the *saved* config (re-read
  from disk), never the draft; the draft and the `● unsaved` marker stay until `s` or a
  discarding close. Nothing in an unsaved draft goes live. The saved config is re-read
  after the fetch also when the hub is clean, so a save made by another session since the
  hub opened is not undone; when the saved endpoint or key no longer match the ones the
  catalogue was fetched with, nothing is applied (`✓ refreshed · not applied: saved proxy
  settings changed`). The periodic refresh goes through the same single-flight refresher
  as boot revalidation and the alias pin, which re-reads the config after the fetch.

Sketch at 80 columns (illustrative, not pixel-exact):

```text
╭─ /cliproxy ──────────────────────────────────────────────────────────────────╮
│ ● unsaved   2 providers · 10 models   …proxy.example.com/v1   key ✓          │
│  1 Models │ 2 Usage │ 3 Diagnostics                                          │
│──────────────────────────────────────────────────────────────────────────────│
│ providers ───────────│ rules · anthropic ─────────────────────────────────── │
│▶ B anthropic      4  │   + claude-opus-*                            3 match │
│  B openai         6  │   − *-preview                                1 match │
│  C corp-glm       0  │ models ── 4 on · 5 off ───────────────────────────── │
│  ＋ new group…       │ ▶ ● claude-haiku-5-5                          pinned │
│                      │   ● claude-opus-5-5                  + claude-opus-* │
│                      │   ○ claude-opus-5-7-preview              − *-preview │
│                      │   ○ claude-sonnet-5-5                                │
╰─ ↑↓ nav · ␣ flip · i include · x exclude · / filter ──── s save · ? keys · q ╯
```

### D10. Models tab

Three panels: providers (left, 20–32 columns), rules (right top, header plus up to four
rows, scrolls), models (right bottom, the rest). The old "assigned" and "available pool"
panels merge into the one model list; `o` (on only) gives back the "what is assigned" view.
Keys: `Tab`/`←`/`→` move between panels, `↑`/`↓` move, `Space`/`Enter` flip a model or
edit a rule, `i` / `x` add an include / exclude pattern from any panel, `d` deletes the
focused rule (rules panel) or custom group (providers panel, with the existing
confirmation), `/` text filter, `o` on only. None of these collide with the global keys
(`1 2 3 [ ] r e s q ?`).

The flip action is the table in the `models-view` spec; it is implemented as a pure
function over the draft and the row (`flipModel(cfg, provider, row)`), tested without any
UI. Exact-id excludes it creates are ordinary entries of the rules panel and can be deleted
there.

*Ids no pattern can name (owner decision 2026-11-30).* An id that contains `*`, is
longer than the 128-character pattern limit, or starts or ends with whitespace cannot be
written as an exact `exclude` entry: the grammar has no escape, long patterns are dropped
and patterns are trimmed on load (the trimmed entry could even exclude a different id). Turning such a model off
when that would need an exclude is refused — `flipModel` returns `refused`, the draft stays
exactly as it was (not marked unsaved) and the hub status line shows `no pattern can name
this id · disable the provider or unpin it`. Unpinning such an id that nothing else selects
still works. No grammar change (no `\*` escape, no literal list).

*Decision (R6, 2026-11-30).* The refusal also covers ids with leading or trailing spaces, not only ids containing `*` or over-long ones.

*Unsupported API in the hub (owner decision 2026-11-30).* A custom group whose `api`, or an
enabled built-in whose effective API, is outside the allowlist registers nothing and owns
no pool model. The resolver reports it (`builtinUnsupportedApi`, `customUnsupportedApi`)
and gives every row of it `unsupported-api` (off); the providers panel shows `⚠` before
the count (the name is cut first, so it fits 80 columns) and the rows read
`unsupported API`. The apply report keeps its `api "…" not in allowlist` skip reason.
Activating a row of such a provider is refused before the draft is touched (`flipModel`
returns `refused`, status line `unsupported API · nothing here can be registered`): a pin
there would register nothing and, in a custom group, would take the model away from the
group where it works.

*Decision (R7, 2026-11-30).* The `unsupported API` reason may be truncated in a narrow row like any other reason; the `⚠` on the provider row carries the signal.

Pattern input: an inline editor in the rules panel. While it is open the model list shows
the D4 diff — `newly on` rows highlighted for an include draft, `turning off` rows for an
exclude draft — and the input shows `N match`. The filter and name prompts keep their
existing components.

### D11. Usage tab

- `renderUsage` becomes group-aware: it returns rows tagged `group | account | window |
  note`, and the view owns cursor, collapse set and scrolling. Rendering stays pure and
  testable on fixed documents and a fixed clock.
- The group summary reuses the footer's account precedence (bound account → active
  routing tier → maximum) through a function exported from `status-quota.ts` that returns
  the 5h and 7d aggregates for a provider without a model scope, so a group header and the
  footer cannot disagree. When the line is too long, account counts are shortened and then
  dropped before the summary is.
- Default collapse state as specified; the collapse set lives for the lifetime of the hub.
- The legend moves to the key reference. The `generated <ISO>` line becomes
  `as of HH:MM` (local clock, the format `formatClock` already produces) on the same line
  as the "no quota lookup" note. Verbose errors wrap at the available width.
- Provider order and account order are unchanged (provider name, then priority).

```text
│ as of 14:02 · no quota lookup: gemini                                        │
│▾ claude   3 accounts         5h 31% ↻4:40 2.1x · 7d 81% ↻2д4ч                │
│   ● ▶ artem@example.com     prio 100 75%  ✓12 ✗0  ◆ this session             │
│      [███░░░░░░░]  31%  5h Session   ↻4:40    2.1x  20%/h  out 14:20         │
│      [████████░░]  81%  7d Weekly    ↻2д4ч    0.4x   2%/h  lasts             │
│   ●   koza@example.com      prio 50       ✓3 ✗0                              │
│▸ codex    2 accounts · 1 off  5h 90% ↻1:05 · 7d 64% ↻5д2ч                    │
```

### D12. Footer segment width

`renderQuotaSegment` builds the windows as structured parts and a pure
`fitSegment(parts, budget)` applies the reduction order from the `quota-status-line` spec.
The budget is `floor(columns / 2)` with `columns` read from `process.stdout.columns` at
paint time (undefined → no limit). A `resize` listener on stdout, installed on
`session_start` and removed on `session_shutdown`, calls `footer.repaint()`, which already
paints from the cache without a network request.

*Alternative.* Budget = full terminal width: the segment would never be cut mid-window,
but on an 80-column terminal it could still take 50 of the 80 cells of a line it shares
with every other extension (see Open Questions).

### D13. Tests

All new logic is pure and tested with the existing harness (`tests/_env.ts`, node
`--experimental-strip-types`): matcher, normalisation, resolver, flip function, footer
fitting. Render tests use an identity theme and assert `visibleWidth(line) === width` for
every line at 60, 80, 120 and 170 columns plus content checks at 80. Backward
compatibility is a golden test: a set of 0.5.0-shaped configs applied against fixed
catalogues must produce the same `registerProvider` calls (providers, model ids, order,
metadata) as the 0.5.0 code path recorded before the refactor.

## Risks / Trade-offs

- [`include: ["*"]` on a built-in provider registers everything the catalogue lists, which
  may make `/model` long] → the rules panel shows the match count before saving; `exclude`
  trims it; this is the user's explicit choice.
- [A pattern silently stops matching after an upstream rename] → Diagnostics marks
  zero-match patterns; a provider that selects nothing is reported as skipped with a reason.
- [Flipping pattern-selected models off accumulates exact-id excludes] → they are visible
  and deletable in the rules panel; the alternative (rewriting the user's pattern) is worse.
- [Name-order ownership between two pattern-only custom groups can surprise] → the loser
  shows `in <group>`, Diagnostics names it, and an explicit pin always wins.
- [A 0.5.0 instance sharing the config drops `include`/`exclude` of a built-in provider
  when its hub attaches a model, because 0.5.0's `attachModel` rebuilds the entry] →
  documented in the README upgrade note; upgrade all Pi instances together.
- [Usage groups collapsed by default show less than 0.5.0 at first glance] → the header
  summary carries the two numbers that matter; `a` expands everything.
- [The half-width budget drops countdowns on 80 columns when a pace warning and a
  model-scoped window coincide] → the multiplier and remaining percent, the parts that
  matter, are kept; the Usage tab has the full figures.
- [Rewriting the Models tab can regress existing flows: new group, delete group, setup
  from inside the hub] → the prompt components are reused unchanged and each flow gets a
  state-level test.
- [A pattern-selected model missing from the pi-ai catalogue gets proxy metadata] → the
  same fallback already used for listed and family-allowed models; `overrides` applies.

## Migration Plan

No migration. A 0.5.0 config loads and behaves identically; the new keys appear in the
file only after the user adds a pattern and saves. Rollback is a downgrade to 0.5.0, which
ignores the two keys: explicit lists keep working and pattern-selected models disappear
until the upgrade is repeated. Release as 0.6.0 on npm; the owner updates with `pi update`.

## Open Questions

Each question below is already decided in the specs so that the change is complete; they
are listed because the owner may prefer the other answer. Overturning one means
`/opsx-update` on the named requirement before apply.

1. **Explicit list versus `exclude`.** Decided: an explicitly listed model is registered
   even when an `exclude` pattern matches it (D3). Alternative: `exclude` always wins.
   Recommendation: keep — it is what makes the one-key flip in the hub work. Affects
   `model-filters` "A provider registers explicit models plus pattern matches" and
   `models-view` "One key flips a model on or off".
2. **Case sensitivity of patterns.** Decided: case-sensitive, like `discoveryExcludes`.
   Alternative: case-insensitive for the new lists only. Recommendation: keep one grammar;
   the preview shows a non-matching pattern immediately. Affects `model-filters` "Patterns
   use a single-wildcard glob grammar".
3. **Default state of Usage groups.** Decided: the session's provider expanded, the others
   collapsed (all expanded when the model has no quota provider). Alternative: everything
   expanded as in 0.5.0. Recommendation: keep — compact, and one key expands all. Affects
   `usage-view` "Usage tab groups accounts by provider".
4. **Footer width budget.** Decided: at most half of the terminal width. Alternative: the
   full width (only guarantees no mid-window cut). Recommendation: half — the line is
   shared with other extensions. Affects `quota-status-line` "Footer segment fits narrow
   terminals".
5. **Telling the user about a newly picked-up model.** Decided: no notification; the model
   simply appears in `/model`, with an info-level log line. Alternative: a one-line Pi
   notification such as `anthropic: +claude-opus-5-6` after a refresh. Recommendation: no
   notification, in line with "information only when it matters". Would add one
   requirement to `model-filters`.
