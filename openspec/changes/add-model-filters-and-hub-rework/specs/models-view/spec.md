# Spec Delta

## Purpose

Let the user control model availability in one list: write rules for families, name the newest eligible version, or make an exception on a single checkbox.

## ADDED Requirements

### Requirement: Models is one list grouped by provider
Models SHALL scroll vertically across providers. Each provider SHALL show its name and distinct available/served counts, a Rules block with signed patterns and match counts, a separate Aliases block with `name = pattern → target` or reason, then its concrete rows sorted by id. Keep provider context and range visible when scrolling. One cursor navigates headings, definitions and rows; focusable headings permit creating definitions even without candidates. `/` and `o` narrow rows without edits, `N`/`D` manage custom groups with explicit deletion confirmation. Empty provider, empty search, on-only with no enabled rows, first run and unavailable catalogue SHALL have distinct messages and actions.

#### Scenario: Two providers fit the same screen
- **WHEN** anthropic and openai each have a short group
- **THEN** both names and their own Rules, Aliases and checkboxes appear at 80 columns; moving to openai requires no tab or provider switch

#### Scenario: Empty provider
- **WHEN** valid discovery returns no models for the focused provider
- **THEN** the Rules and Aliases headings remain available with `+` and `=`; adding a future-only definition does not invent a model

### Requirement: Checkboxes explain effective availability
Each row SHALL show `[x]` or `[ ]` and words beside a compact reason: `+ rule`, `− rule`, `H on/off by hand`, `= <alias>`, `K kept`, `! not on proxy`, or `no match`. Show the decisive reason first and contributing or overridden causes; focused detail names full ids, matching rules, aliases, blocking gate or ownership conflict and what Space would do. `?` SHALL explain the legend without requiring documentation or colour.

#### Scenario: Manual over rule
- **WHEN** the hand mark disables an included model
- **THEN** the row says `[ ]`, `H off by hand` and `+ rule`; focus explains clearing the mark restores the include

#### Scenario: Remembered id absent from proxy
- **WHEN** a manually enabled id is absent from a usable catalogue
- **THEN** its unchecked row says `! not on proxy` and notes the mark; it is absent from registration and both counts; Space can clear the mark

### Requirement: Space only sets or clears a manual mark
On an eligible unmarked model Space SHALL stage the opposite of effective availability for this provider and exact id. On any marked model (including implicit legacy on) Space SHALL clear the mark and follow rules, even if the resulting checkbox stays the same. Space SHALL NOT create, edit, reorder or remove any include, exclude or alias, alter a `models` list, toggle a provider, or delete binding history. Results including alias fallback recompute in the draft; only Save applies. Focus on a kept-only row SHALL explain the resume consequence before opting out. Availability and compatibility gates still apply.

#### Scenario: Two presses restore a rule-driven draft
- **WHEN** Space is pressed twice on an unmarked included id, without intervening edits
- **THEN** the first press stages manual-off, the second removes it, and both the original selection and original dirty count return

#### Scenario: Odd ids need no special pattern handling
- **WHEN** Space turns off a served included literal id `a*b` and the user saves and reopens
- **THEN** only that id is marked off, `ab` still follows the include, and the saved include, exclude and alias definitions equal their pre-flip values

#### Scenario: Clear a legacy member after a rule change
- **WHEN** Space clears a legacy implied hand-on for a model also enabled by an include
- **THEN** it stays checked with only the rule reason; saving preserves its original list entry but not its selection priority

### Requirement: Only explicit editors change rules or aliases
`+` SHALL open a rule editor for the focused provider with Include/Exclude and an empty Pattern; `=` SHALL open a separate blank alias editor there. `e` edits the focused definition, `d` deletes that definition in the draft and is not a model-row action. The rule editor SHALL show live raw match count and net checkbox changes using the draft catalogue, no fetch. Invalid, duplicate or overlong rules SHALL NOT stage; a valid exact or zero-match pattern may stage. Enter stages valid input, Esc cancels; focus returns to the definition or its block.

#### Scenario: Add from a model row
- **WHEN** the user presses `+` from `claude-opus-5-5`, types `claude-opus-*` and two models match but one is already on
- **THEN** Pattern starts empty, the include preview shows two matches and one additional checkbox, and typing has changed neither config nor registrations

#### Scenario: Preview an exclusion with alias fallback
- **WHEN** the new exclude pattern hits the newest eligible alias target
- **THEN** the preview shows the affected checkboxes and next eligible target or `nothing matches`; Esc leaves the draft unchanged
