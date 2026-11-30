# Spec Delta

## Purpose

Let users own stable model names locally, preview which concrete version each name selects, and adopt useful defaults without enabling them implicitly.

## ADDED Requirements

### Requirement: Aliases belong to the local configuration
The extension SHALL persist each definition (name, provider, pattern) in `aliases` in its Pi extension config, never on the proxy. Names SHALL be unique `prefix/id` pairs; a bare name uses `latest/`. Built-in and configured real provider names are reserved prefixes. A definition without an eligible target SHALL remain editable and saveable.

#### Scenario: Local name
- **WHEN** the user saves `cheap` for anthropic and `claude-haiku-*`
- **THEN** the reloaded definition is `latest/cheap` and no request changes the bridge

#### Scenario: Name conflict
- **WHEN** a user types `anthropic/opus` or a name another definition owns
- **THEN** the field identifies the collision and Enter does not commit it

### Requirement: Newest is a numeric comparison within the selected provider
An alias SHALL match the whole candidate id, with `*` capturing a version: one or more decimal components separated by dots or dashes. Compare those components numerically from left to right, not by catalogue order or string order. A non-version capture SHALL be identified as skipped. The resolver SHALL choose the newest eligible match, even if it was previously off; an `exclude` SHALL disqualify a candidate as an alias target. If all are excluded the UI SHALL name the blocking rule; if none match it SHALL say so. Neither state registers the alias. An explicitly disabled provider SHALL block the definition regardless of matches. Saving the alias SHALL NOT enable that provider.

#### Scenario: Provider off
- **WHEN** a user saves an alias with a matching model under an explicitly disabled provider
- **THEN** the saved alias reads `provider off`, neither it nor its target is registered through it, and it resolves without re-creation when the user enables the provider

#### Scenario: Numbers not strings
- **WHEN** `gpt-9-sol` and `gpt-10.1-sol` match `gpt-*-sol`
- **THEN** the target is `gpt-10.1-sol`

#### Scenario: Skip a qualifier
- **WHEN** `gpt-image-2.6-flare` and `gpt-image-2.6` match `gpt-image-*`
- **THEN** the latter wins; the preview explains that `2.6-flare` is not a version and illustrates a more specific pattern

#### Scenario: Excluded newest
- **WHEN** 5-6 and 5-5 match but 5-6 is excluded
- **THEN** the alias selects 5-5; if it too is excluded the alias remains configured but hidden

### Requirement: Suggestions are inert until adopted
The hub SHALL offer the historical `latest/` names opus, sonnet, haiku, fable (anthropic, `claude-<name>-*`) and gpt-astra, gpt-sol, gpt-terra, gpt-luna (openai, `gpt-*-<suffix>`). Show only suggestions with a matching catalogue model and neither an occupied name nor an owned provider/pattern pair. `a` or Enter adopts one, `A` adopts all visible suggestions into the draft. Adoption creates ordinary editable definitions; suggestions alone SHALL NOT enable any name or target.

#### Scenario: Rename or remove a suggestion
- **WHEN** the user adopts latest/haiku and renames it my/cheap
- **THEN** the same provider/pattern suggestion stays hidden; deleting my/cheap makes it eligible again

#### Scenario: Fresh installation
- **WHEN** all eight families are available on a new connection
- **THEN** the list offers eight suggestions and `/model` contains none of those aliases until adopted and saved

### Requirement: Upgrade imports only effective legacy aliases once
For an existing 0.5.0 config with no `aliases` key, the first usable live legacy catalogue SHALL seed local definitions for the aliases actually selectable under the old config and catalogue, using the old names. In the same migration the extension SHALL seed retention with all concrete provider/id pairs registered by 0.5.0 in that snapshot, including former family-only versions. The migration SHALL remain retryable until both the seed and alias import are durable. The extension SHALL persist the collection even if empty and notify the user how many were imported and where to edit them. An unavailable legacy catalogue SHALL NOT complete migration as an empty result. A fresh config SHALL start with an explicit empty collection. Subsequent runs SHALL NOT restore deleted aliases or consume server resolutions as local choices.

#### Scenario: Non-suggestion alias
- **WHEN** an effective legacy alias is outside the eight suggestions
- **THEN** import it under its old name with its concrete registration provider and supplied local-grammar pattern; if missing or invalid, use its exact concrete id and identify that fallback in the migration notice

#### Scenario: Same-snapshot migration
- **WHEN** the old registry contains three concrete Opus versions but only one effective alias `latest/opus`
- **THEN** one local definition is imported and all three concrete versions seed history, regardless of evidence of a session binding; models never registered by 0.5.0 do not seed history

#### Scenario: Subset and restart
- **WHEN** only opus and gpt-sol were effective on the old config
- **THEN** only those two names are imported; deleting opus and restarting does not recreate it

#### Scenario: Offline upgrade
- **WHEN** only cached discovery or a fallback listing without legacy alias evidence is available
- **THEN** migration waits, without writing the marker or inferring eight aliases

#### Scenario: Occupied prefix
- **WHEN** the old config owns a custom group called latest
- **THEN** the group keeps its name and no shadow latest provider is imported

### Requirement: The Aliases tab previews and edits local names
The tab SHALL be one scrollable list, owned aliases above Suggested, with name, provider, pattern and current target or warning; Selected explains new versus resumed sessions. `n` opens a form prefilled with `latest/`, `e` edits, `d` deletes from the draft. Name, provider and pattern fields SHALL have inline guidance; Resolves to recomputes locally on every edit, newest first, showing skipped versions, picker label and Models effect. Empty/incomplete or invalid input (including spaces in a pattern) SHALL not commit. Enter commits valid input to the draft only; Esc cancels.

#### Scenario: No owned aliases
- **WHEN** the list has suggestions only
- **THEN** the cursor starts on the first suggestion and Selected explains what adding it means

#### Scenario: Edit and cancel
- **WHEN** changing the pattern changes the winner
- **THEN** the preview shows the new target and whether it would turn on; Esc restores the original definition and registrations

#### Scenario: No target
- **WHEN** a saved definition matches no current candidate
- **THEN** its warning explains why it is hidden; a later live match resolves it without a config edit
