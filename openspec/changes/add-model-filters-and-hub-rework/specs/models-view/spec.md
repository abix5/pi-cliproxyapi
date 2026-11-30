# Spec Delta

## Purpose

Show which models Pi can use, why each one is on or off, and the effect of editing a rule before saving it to the local configuration.

## ADDED Requirements

### Requirement: A single list follows the selected provider
Models SHALL have a horizontally scrolling provider strip (`←→`, enabled/total), followed by Rules and Models traversed by one cursor. Sort candidates by name irrespective of enabled state; include explicit catalogue misses. `/` filters by id/name and `o` shows only enabled rows without editing. Show a visible range and scroll direction when needed. `N` creates and `D` deletes a custom group with confirmation for deletion. Empty lists SHALL explain why; on a configured but unselected installation, Start here explains Space, n and Aliases until a model or rule is added.

#### Scenario: Browse a large provider
- **WHEN** openai has 18 candidates and the cursor is in the middle
- **THEN** the visible range and both scroll directions are indicated; flipping does not sort the row elsewhere

#### Scenario: Empty filter
- **WHEN** a filter zzz matches no names
- **THEN** the body identifies the filter, not a discovery failure

### Requirement: Selected explains the actual selection and next action
Each served row SHALL show `●` or `○` and why: `by hand`, `+ <rule>`, `− <rule>`, `alias <name>`, `kept` (legacy seed) or `kept · was <name>` (known binding), `in group <owner>`, API or unavailable warnings, or blank for unmatched/off. An explicitly configured but unserved id SHALL instead have its own `✕ not on proxy` marker, remain removable and never count as registered. Unsupported providers SHALL be marked, not silently empty. Selected SHALL describe the winning reason, relevant competing rule and what Space will change, including fallback to an older alias target or loss of resume support. For served models markers and counts SHALL agree with registration.

#### Scenario: Missing explicit model
- **WHEN** `glm-4.7` stays in the explicit list but is absent from the proxy catalogue
- **THEN** its row shows `✕` and `not on proxy`, Selected offers removal from the list, and neither the provider’s enabled count nor the picker total includes it

#### Scenario: Overlapping rules
- **WHEN** gpt-5.6-sol matches + gpt-*-sol and − gpt-5*
- **THEN** its off row names the exclude, Selected explains both rules and Space can turn it on by hand

#### Scenario: Kept model
- **WHEN** the selected model is on only for earlier bound sessions
- **THEN** Selected identifies its previous alias and warns before the user turns it off

### Requirement: One key flips a model on or off
Pressing `Space` on a model row SHALL flip the model's effective state with the smallest change to the draft:

- explicitly configured but `✕ not on proxy` → remove its explicit entry;
- served, off and not excluded → the model is pinned;
- off because of an exact-id entry in `exclude` → that entry is removed;
- off because of a wildcard `exclude` pattern → the model is pinned;
- off because another custom group owns it → the model is pinned here and removed from the other group's explicit list;
- on and pinned → the pin is removed, and if a pattern or a local alias would still select the model, its exact id is added to `exclude`;
- on by pattern or local alias only → its exact id is added to `exclude`.

After the action the row SHALL show the new state and reason, and the draft SHALL be marked unsaved. User wildcard rules SHALL NOT be changed by a flip. Turning off a kept-only model SHALL remove its retention on save.

An id that contains `*`, is longer than 128 characters, or starts or ends with whitespace (patterns are trimmed on load) cannot be written as an exact `exclude` entry. When turning such a model off would need its exact id in `exclude`, the flip SHALL be refused: the draft SHALL stay unchanged and SHALL NOT be marked unsaved, and the hub status line SHALL show a one-line hint that no pattern can name this id and that the provider can be disabled or the id unpinned instead. Unpinning such an id that nothing else selects SHALL work as for any other id.

A provider whose API cannot be registered (row reason `unsupported API`) turns no model on, so activating one of its rows SHALL be refused before the draft is touched: no group's `models`, `include` or `exclude` SHALL change, the draft SHALL NOT be marked unsaved, and the hub status line SHALL read `unsupported API · nothing here can be registered`. In particular, a model pinned in another group SHALL stay pinned there.

#### Scenario: Pin an unmatched model
- **WHEN** the user activates `claude-sonnet-5-5`, which is off with no reason
- **THEN** the row reads on `by hand` and the draft's `models` contains `claude-sonnet-5-5`

#### Scenario: Turn off a pattern match
- **WHEN** the user activates `claude-opus-5-4`, which is on by `+ claude-opus-*`
- **THEN** the row reads off `− claude-opus-5-4`, the draft's `exclude` contains `claude-opus-5-4`, and `include` still contains `claude-opus-*`

#### Scenario: Turn it back on
- **WHEN** the user activates that row again
- **THEN** `claude-opus-5-4` is removed from `exclude` and the row reads on `+ claude-opus-*`

#### Scenario: Override a wildcard exclude
- **WHEN** the user activates `claude-opus-5-7-preview`, which is off by `− *-preview`
- **THEN** the row reads on `by hand` and `exclude` still contains `*-preview`

#### Scenario: Take a model from another group
- **WHEN** `corp-b` is selected and the user activates `glm-4.7`, which is off `in corp-a`
- **THEN** `glm-4.7` is pinned in `corp-b` and no longer listed in `corp-a`

#### Scenario: Activate a model in a group with an unsupported API
- **WHEN** `corp-a` pins `glm-4.7`, `corp-b` has `api: "google-generative-ai"`, and the user activates `glm-4.7` in `corp-b`, which is off `unsupported API`
- **THEN** the draft is unchanged and not marked unsaved, `glm-4.7` still reads on `by hand` in `corp-a`, and the status line reads `unsupported API · nothing here can be registered`

#### Scenario: Id no pattern can name
- **WHEN** `corp-b` has `include: ["*"]` and the user activates `glm*literal`, which is on by `+ *`
- **THEN** the draft is unchanged and not marked unsaved, the row still reads on `+ *`, and the status line reads `no pattern can name this id · disable the provider or unpin it`

### Requirement: A labelled rule form previews net effects
`n` SHALL open New rule for the current provider; `e` or Enter on a rule opens Edit rule; `d` removes the focused rule from the draft. Kind (include/exclude) and Pattern SHALL have explanations and an example. On a versioned model prefill the family pattern; elsewhere offer an empty input with `* = any text`. After each keystroke Effect SHALL distinguish match count from actual transitions/already-on/off, with changed matching rows first, unchanged matches next and nonmatches summarized. Use the same resolver as registration, without fetching. Exact names match just one id; zero matches are valid future rules, duplicates and overlong input are diagnosed, empty input cannot add a rule. Esc cancels, Enter stages a valid rule, focuses it and updates the projected count. Adding an include enables the built-in provider in the draft.

#### Scenario: Start from a version
- **WHEN** the cursor is on gpt-6.1-sol and n is pressed
- **THEN** Pattern is gpt-*-sol; if four match and one is already on by hand, Effect shows four matches but only three turn on

#### Scenario: Preview exclude
- **WHEN** a matching model is explicit and another is on only by include
- **THEN** the first stays on by hand and the second is previewed as turning off

#### Scenario: No matches or duplicate
- **WHEN** a user types a future pattern and later attempts to add it again
- **THEN** the first can be staged with a zero-match warning; the duplicate is identified and creates no extra entry
