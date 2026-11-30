# Proposal

## Why

A model enabled in CLIProxyAPI does not reach Pi until its exact id is whitelisted a second
time in this extension's config, so every new model or version costs the user two edits in
two places. The only automation today is the `latest/*` family rule from 0.5.0, which works
for bridge-published alias families of built-in providers and nothing else. At the same
time the `/cliproxy` hub has outgrown its frame: at 80 columns the bottom border with key
hints is 112 cells wide on the Models tab (89 on Usage) and breaks the box, the status
header (about 102 cells) clips the `● unsaved` state, the hub does not open at all when
discovery fails, and the footer quota segment can take most of a narrow terminal's status
line. Release 0.6.0 fixes both: the model set is described once, by patterns, and the hub
is rebuilt around that.

## What Changes

- **Model filters.** Every provider entry in the config (`builtinProviders.<name>`,
  `customProviders.<slug>`) accepts two optional lists, `include` and `exclude`, of glob
  patterns where `*` is the only wildcard. A provider registers its explicitly listed
  models plus every discovered model that matches an `include` pattern and no `exclude`
  pattern. Patterns are re-evaluated every time the catalogue is applied, so a new version
  of an included family appears without touching the config.
- **No behaviour change without patterns.** Existing explicit `models` lists keep working
  exactly as in 0.5.0; no default pattern is introduced by loading, saving or the setup
  wizard; the config file is never rewritten to add the new keys. One deliberate exception
  (owner decision 2026-11-30): a model listed explicitly in two custom groups registers
  once, under the first group in config order.
- **`discoveryExcludes` stays as is** (not deprecated, default `["*:*"]` unchanged). It
  keeps filtering the catalogue itself on the `/v1/models` fallback path and therefore
  precedes provider filters: an id it removes can never be re-added by `include`. It now
  shares the one glob grammar and matcher with the new lists.
- **Sessions stay pinned.** Filters only decide which models are registered. They never
  switch a session's model, and the `latest/*` pin and resume behaviour from 0.5.0 is
  unchanged; the family auto-allow rule now reads the filtered selection and respects
  `exclude`.
- **Hub rework (`/cliproxy`).**
  - Models tab: a provider list, a rules panel (include/exclude patterns with match
    counts) and one model list that shows every discovered candidate with its state and the
    reason for it (`pinned`, `+ pattern`, `− pattern`, `latest family`, `in <group>`, …).
    Typing a pattern previews live which discovered models it matches before it is
    committed. One key flips a model on or off.
  - Usage tab: accounts grouped by provider, each group with a one-line summary and
    collapse/expand; explicit loading, error and empty states.
  - Shell: a key-hint footer that always fits the frame, a `?` key reference, a status
    header that never clips the save state, uniform empty and error states, a hub that
    opens (from the cached catalogue or with an error state) when discovery fails, and a
    confirmation before discarding unsaved edits. Everything fits 80 columns.
  - Diagnostics tab: filter report (matches per pattern, patterns that match nothing,
    models lost to another group) and the effective `discoveryExcludes`.
- **Footer quota segment on narrow terminals.** The segment is fitted to a width budget by
  dropping detail in a fixed order instead of being cut mid-window by Pi's truncation.
- Durations keep the existing formats everywhere: `4:40` under 24 hours, `2д4ч` from a day
  up.

Not in this change: automatic model routing or a task classifier (which model to use for
which task). That is a separate future Pi plugin; this change only decides which models
exist in Pi.

## Capabilities

### New Capabilities
- `model-filters`: per-provider `include`/`exclude` glob patterns that select which
  discovered models are registered — grammar, precedence against explicit lists and
  `discoveryExcludes`, automatic pick-up of new models, backward compatibility.
- `models-view`: the `/cliproxy` Models tab — providers, the rules panel, the model list
  with state and reason, toggling, pattern editing with live preview.
- `hub-shell`: the `/cliproxy` hub frame shared by all tabs — 80-column fit, status
  header, key-hint footer, key reference, empty and error states, behaviour when discovery
  fails, unsaved-changes guard.

### Modified Capabilities
- `usage-view`: accounts are grouped by provider with a summary line and collapse/expand
  (window rows are shown for expanded groups only); loading, error and empty states; an
  80-column fit requirement.
- `quota-status-line`: the footer segment fits a width budget on narrow terminals.
- `alias-models`: the family auto-allow rule is defined over the filtered selection
  (explicit list plus `include` matches) and honours `exclude`; alias registration names
  pattern-selected models as valid targets.

## Impact

- Code: new `src/model-filter.ts` (matcher, pattern normalisation, selection resolver used
  by both registration and the hub preview); `src/config.ts` (types, normalisation, save
  without key churn); `src/apply.ts` (register from the resolver); `src/compat.ts`
  (`isExcluded` on the shared matcher); `src/aliases.ts` call site (auto-allow input and
  `exclude`); `src/ui-hub/*` (shell, footer hints, key reference, all three views);
  `src/ui-picker/*` (rows, mutations that preserve the new keys); `src/ui-frame.ts`
  (fitted footer); `src/ui-usage.ts` (provider groups); `src/status-quota.ts`,
  `src/quota-footer.ts`, `index.ts` (width budget, repaint on resize); `src/commands.ts`
  (open the hub on discovery failure).
- Config: two new optional keys per provider. No migration; a 0.5.0 config loads and
  behaves identically, except that a model listed in two custom groups registers only
  under the first. Downgrading to 0.5.0 ignores the patterns (explicit lists still
  work).
- No bridge or contract change: patterns are evaluated on the client against the catalogue
  the extension already fetches. No new dependency.
- Docs: README Config and hub sections. Release 0.6.0 to npm.
