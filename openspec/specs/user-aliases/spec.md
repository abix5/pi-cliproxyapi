# user-aliases Specification

## Purpose
Let users own stable model names locally, preview which concrete version each name selects, and discover useful names without enabling them implicitly.

## Requirements

### Requirement: Aliases belong to the local configuration
The extension SHALL persist each definition (name, provider, pattern) in `aliases` in its Pi extension config, never on the proxy. Names SHALL be unique `prefix/id` pairs; a bare name uses `latest/`. Built-in and configured real provider names are reserved prefixes. A definition without an eligible target SHALL remain editable and saveable.

#### Scenario: Local name
- **WHEN** the user saves `cheap` for anthropic and `claude-haiku-*`
- **THEN** the reloaded definition is `latest/cheap` and no request changes the bridge

#### Scenario: Group removed with saved aliases
- **WHEN** a custom group is deleted or a saved alias is loaded without its provider
- **THEN** the Aliases tab keeps the definition, marked unavailable, with edit and delete available; neither group deletion nor reload removes the alias or recreates the group

#### Scenario: Name conflict
- **WHEN** a user types `anthropic/opus` or a name another definition owns
- **THEN** the field identifies the collision and Enter does not commit it

### Requirement: Newest is a numeric comparison within the selected provider
An alias SHALL match the whole candidate id, with `*` capturing a version: one or more decimal components separated by dots or dashes. Compare those components numerically from left to right, not by catalogue order or string order. A non-version capture SHALL be identified as skipped. The resolver SHALL choose the newest eligible match, even if it had no include. Any matching `exclude` SHALL disqualify a candidate as an alias target, even when a pin makes the excluded concrete id selectable. Only the newest eligible match is enabled by this alias. With no eligible match the UI SHALL say `nothing matches` and explain the cause, naming a blocking rule where applicable. Neither state registers the alias. An explicitly disabled provider SHALL block the definition regardless of matches. Saving the alias SHALL NOT enable that provider.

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

#### Scenario: A hand mark does not make an excluded version the winner
- **WHEN** 5-6 and 5-5 match, 5-6 is excluded and the user sets a hand mark on 5-6
- **THEN** 5-6 is on as a concrete model but the alias still selects 5-5; removing the exclude makes 5-6 the winner again without editing the alias definition

### Requirement: Suggested names are examples only
The empty Aliases tab and the blank alias form SHALL suggest one of the historical `latest/` examples opus, sonnet, haiku, fable (anthropic, `claude-<name>-*`) and gpt-astra, gpt-sol, gpt-terra, gpt-luna (openai, `gpt-*-<suffix>`) as text, limited to applicable matches with no occupied name. Examples SHALL NOT become entries by navigation, bulk adoption or opening the blank form.

#### Scenario: Fresh installation
- **WHEN** all eight families are served but the user has not defined an alias
- **THEN** the Aliases tab shows one example as text, the list holds no definitions and none of the names appear in `/model`

### Requirement: Upgrade imports only effective legacy aliases once
For an existing 0.5.0 config with no `aliases` key, the first usable live legacy catalogue SHALL seed local definitions for the aliases actually selectable under the old config and catalogue, using the old names. In the same migration the extension SHALL seed retention with all concrete provider/id pairs registered by 0.5.0 in that snapshot, including former family-only versions. The migration SHALL remain retryable until both the seed and alias import are durable. The extension SHALL persist the collection even if empty and notify the user how many were imported and that they are edited on `/cliproxy → 2 Aliases`. An unavailable legacy catalogue SHALL NOT complete migration as an empty result. A fresh config SHALL start with an explicit empty collection. Subsequent runs SHALL NOT restore deleted aliases or consume server resolutions as local choices.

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

### Requirement: Aliases are edited on their own tab
The Aliases tab SHALL list every owned definition as `alias → the model it picks now`, with its pattern and provider in quieter columns, or `⚠ reason` when it picks nothing (no match, excluded, provider off, unavailable provider). Aliases SHALL NOT be shown or edited on Models. `a` opens an empty form with name, pattern and provider; `e`/Enter edits the focused definition; `d` removes it from the draft. A bare name gets the `latest/` prefix, shown while typing. The provider SHALL follow the pattern (first provider serving a match) until the user chooses one with `←`/`→`. The form SHALL show the newest eligible target live, or why there is none, or one `✗` validation error. No keystroke fetches data. Invalid names, collisions and malformed patterns cannot stage; valid unresolved definitions can. Enter stages, Esc cancels, global Save persists. Help explains new versus running sessions.

#### Scenario: Add and cancel
- **WHEN** a user presses `a` on the Aliases tab and types `latest/opus` and `claude-opus-*`
- **THEN** the provider becomes anthropic automatically and the form shows `→` the newest eligible concrete id; Esc restores the prior draft with no alias registration

#### Scenario: No target
- **WHEN** a saved definition matches no current candidate
- **THEN** its row shows `⚠` with the reason; a later eligible live match resolves it without a config edit

#### Scenario: Orphaned definition
- **WHEN** the custom group an alias belongs to is deleted
- **THEN** the alias stays on the Aliases tab marked unavailable and can still be edited or deleted, including after restart
