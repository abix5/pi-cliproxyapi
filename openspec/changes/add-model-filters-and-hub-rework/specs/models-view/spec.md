# Spec Delta

## Purpose

Let the user decide, in the /cliproxy Models tab, which discovered models each provider registers — by flipping single models or by editing include and exclude patterns with a live preview of what they match — and always see why a model is on or off.

## ADDED Requirements

### Requirement: Models tab lists providers with the number of models they would register
The Models tab SHALL list every built-in provider the catalogue offers models for and every custom group of the draft config, followed by a row that creates a new custom group. Each provider row SHALL show whether it is built-in or custom and the number of models it would register with the current draft, counting explicit models, pattern matches and family versions alike.

#### Scenario: Count includes pattern matches
- **WHEN** `anthropic` has one pinned model and `include: ["claude-opus-*"]` matching three other catalogue models
- **THEN** the `anthropic` row shows 4

#### Scenario: Provider with nothing selected
- **WHEN** `openai` has no listed models and no patterns
- **THEN** the `openai` row shows 0 and is displayed as inactive

### Requirement: Models tab marks providers whose API cannot be registered
A custom group whose `api`, or an enabled built-in provider whose effective API, is outside the set of APIs the extension can register SHALL be marked with `⚠` before its count in the providers panel, and every model row of that provider SHALL be off with the reason `unsupported API`, so the hub shows why nothing of it is registered without reading the apply report. The marker and the reason SHALL fit at a hub width of 80 columns, shortening the provider name before the marker and the count.

#### Scenario: Unsupported API on a custom group
- **WHEN** the custom group `corp-gemini` has `api: "google-generative-ai"`, lists `glm-5` and has `include: ["*"]`, and the hub is 80 columns wide
- **THEN** the providers panel shows `corp-gemini` with `⚠` and `0`, every line is exactly 80 columns wide, and every row of `corp-gemini` is off with the reason `unsupported API`

#### Scenario: Unsupported API override on a built-in provider
- **WHEN** `anthropic` is enabled with `apiOverride: "google-generative-ai"`
- **THEN** the `anthropic` row shows `⚠` and `0`, and every `anthropic` model row is off with the reason `unsupported API`

### Requirement: The model list shows every candidate with its state and the reason
For the selected provider the Models tab SHALL show one list holding every candidate model of that provider (its catalogue models for a built-in provider, the custom pool for a custom group) plus any explicitly listed model the proxy does not serve. Each row SHALL show whether the model would be registered ("on") or not ("off") and the reason:

- `pinned` — listed explicitly;
- `+ <pattern>` — selected by that `include` pattern (the first one that matches);
- `latest family` — a version of an allowed alias family;
- `− <pattern>` — matched by that `exclude` pattern;
- `in <group>` — owned by another custom group;
- `api mismatch` — matched by a pattern but incompatible with the group's API;
- `not on proxy` — listed explicitly but absent from the catalogue;
- `unsupported API` — the provider's API cannot be registered, so none of its models is;
- no reason — off and not matched by anything.

The list header SHALL show how many rows are on and how many are off. The state and reason shown SHALL be the ones registration uses for the same draft and catalogue.

#### Scenario: Mixed states
- **WHEN** `anthropic` has `models: ["claude-haiku-5-5"]`, `include: ["claude-opus-*"]`, `exclude: ["*-preview"]`, and the catalogue lists `claude-haiku-5-5`, `claude-opus-5-6`, `claude-opus-5-7-preview` and `claude-sonnet-5-5`
- **THEN** the list shows `claude-haiku-5-5` on `pinned`, `claude-opus-5-6` on `+ claude-opus-*`, `claude-opus-5-7-preview` off `− *-preview`, `claude-sonnet-5-5` off with no reason, and the header reads `2 on · 2 off`

#### Scenario: Model owned by another group
- **WHEN** the custom group `corp-b` is selected and `glm-4.7` is pinned in `corp-a`
- **THEN** the `glm-4.7` row is off with the reason `in corp-a`

#### Scenario: Preview agrees with registration
- **WHEN** the draft is saved without further edits
- **THEN** the models registered for each provider are exactly the rows that were shown as on

### Requirement: One key flips a model on or off
Activating a model row (`Space` or `Enter`) SHALL flip the model's effective state with the smallest change to the draft:

- off and not excluded → the model is pinned;
- off because of an exact-id entry in `exclude` → that entry is removed;
- off because of a wildcard `exclude` pattern → the model is pinned;
- off because another custom group owns it → the model is pinned here and removed from the other group's explicit list;
- on and pinned → the pin is removed, and if a pattern or an alias family would still select the model, its exact id is added to `exclude`;
- on by pattern or alias family only → its exact id is added to `exclude`.

After the action the row SHALL show the new state and reason, and the draft SHALL be marked unsaved. Patterns the user wrote SHALL NOT be changed or removed by flipping a model.

An id that contains `*`, is longer than 128 characters, or starts or ends with whitespace (patterns are trimmed on load) cannot be written as an exact `exclude` entry. When turning such a model off would need its exact id in `exclude`, the flip SHALL be refused: the draft SHALL stay unchanged and SHALL NOT be marked unsaved, and the hub status line SHALL show a one-line hint that no pattern can name this id and that the provider can be disabled or the id unpinned instead. Unpinning such an id that nothing else selects SHALL work as for any other id.

A provider whose API cannot be registered (row reason `unsupported API`) turns no model on, so activating one of its rows SHALL be refused before the draft is touched: no group's `models`, `include` or `exclude` SHALL change, the draft SHALL NOT be marked unsaved, and the hub status line SHALL read `unsupported API · nothing here can be registered`. In particular, a model pinned in another group SHALL stay pinned there.

#### Scenario: Pin an unmatched model
- **WHEN** the user activates `claude-sonnet-5-5`, which is off with no reason
- **THEN** the row reads on `pinned` and the draft's `models` contains `claude-sonnet-5-5`

#### Scenario: Turn off a pattern match
- **WHEN** the user activates `claude-opus-5-4`, which is on by `+ claude-opus-*`
- **THEN** the row reads off `− claude-opus-5-4`, the draft's `exclude` contains `claude-opus-5-4`, and `include` still contains `claude-opus-*`

#### Scenario: Turn it back on
- **WHEN** the user activates that row again
- **THEN** `claude-opus-5-4` is removed from `exclude` and the row reads on `+ claude-opus-*`

#### Scenario: Override a wildcard exclude
- **WHEN** the user activates `claude-opus-5-7-preview`, which is off by `− *-preview`
- **THEN** the row reads on `pinned` and `exclude` still contains `*-preview`

#### Scenario: Take a model from another group
- **WHEN** `corp-b` is selected and the user activates `glm-4.7`, which is off `in corp-a`
- **THEN** `glm-4.7` is pinned in `corp-b` and no longer listed in `corp-a`

#### Scenario: Activate a model in a group with an unsupported API
- **WHEN** `corp-a` pins `glm-4.7`, `corp-b` has `api: "google-generative-ai"`, and the user activates `glm-4.7` in `corp-b`, which is off `unsupported API`
- **THEN** the draft is unchanged and not marked unsaved, `glm-4.7` still reads on `pinned` in `corp-a`, and the status line reads `unsupported API · nothing here can be registered`

#### Scenario: Id no pattern can name
- **WHEN** `corp-b` has `include: ["*"]` and the user activates `glm*literal`, which is on by `+ *`
- **THEN** the draft is unchanged and not marked unsaved, the row still reads on `+ *`, and the status line reads `no pattern can name this id · disable the provider or unpin it`

### Requirement: Patterns are edited in a rules panel
The Models tab SHALL show, for the selected provider, a rules panel listing its `include` patterns (marked `+`) and `exclude` patterns (marked `−`), each with the number of the provider's candidates it matches. The user SHALL be able to add an include pattern (`i`), add an exclude pattern (`x`), edit the focused pattern (`Enter`) and delete it (`d`). Committing an empty pattern SHALL cancel the edit; committing a pattern the list already contains SHALL leave the list unchanged; a pattern longer than 128 characters SHALL be rejected with a message and the input kept open. Any change to the rules SHALL mark the draft unsaved, and nothing SHALL be registered until the draft is saved. Adding an include pattern to a built-in provider SHALL enable that provider in the draft.

#### Scenario: Add an include pattern
- **WHEN** the user presses `i`, types `claude-opus-*` and presses `Enter` on `anthropic`
- **THEN** the rules panel lists `+ claude-opus-*` with its match count, the draft is unsaved, and `anthropic` is enabled in the draft

#### Scenario: Delete a pattern
- **WHEN** the user focuses `− *-preview` and presses `d`
- **THEN** the pattern disappears from the panel and the models it excluded are re-evaluated

#### Scenario: Duplicate pattern
- **WHEN** the user adds `gpt-*` to a provider whose `include` already holds `gpt-*`
- **THEN** the list still holds `gpt-*` once

#### Scenario: No patterns yet
- **WHEN** the selected provider has no patterns
- **THEN** the rules panel shows one dim line saying there are no patterns and naming the keys that add one

### Requirement: A pattern being typed previews its matches
While a pattern is being typed, after every keystroke the model list SHALL show which candidates of the selected provider the text typed so far matches and SHALL show their count next to the input. For an include pattern the preview SHALL distinguish candidates it would newly turn on from candidates that are already on or that stay off because of an `exclude` pattern; for an exclude pattern it SHALL mark the candidates it would turn off. A text that matches nothing SHALL show `0 match` as a warning. The preview SHALL be computed from the catalogue already loaded, without network access. `Esc` SHALL cancel the edit and restore the list; `Enter` SHALL commit the pattern.

#### Scenario: Preview narrows as the user types
- **WHEN** the user presses `i` on `anthropic` and types `claude-o`, then `pus-*`
- **THEN** after `claude-o` the input shows `0 match`, and after `claude-opus-*` it shows `3 match` with the three opus rows marked as newly on

#### Scenario: Preview of an exclude pattern
- **WHEN** the user presses `x` and types `*-preview` while one preview model is on by pattern
- **THEN** that row is marked as turning off and the input shows `1 match`

#### Scenario: Cancel
- **WHEN** the user presses `Esc` while typing a pattern
- **THEN** the draft is unchanged and the list shows the states from before the edit

### Requirement: The model list can be narrowed
The user SHALL be able to narrow the model list with a text filter (`/`) that keeps rows whose id or display name contains the text, case-insensitively, and to switch between all rows and only the rows that are on (`o`). Narrowing SHALL NOT change the draft. Custom-pool rows SHALL stay grouped by upstream owner.

#### Scenario: Text filter
- **WHEN** the user presses `/` and types `opus`
- **THEN** only rows whose id or name contains `opus` remain, and the header still reports the counts for the whole provider

#### Scenario: On only
- **WHEN** the user presses `o` on a provider with 4 rows on and 30 off
- **THEN** the list shows the 4 rows that are on

### Requirement: Models tab says why a list is empty
When a panel of the Models tab has nothing to show it SHALL show one dim line that states the cause: no catalogue (with the key that retries discovery), no providers offered by the proxy, no candidates for the selected provider, no rows matching the text filter (naming the filter text), or no rows on.

#### Scenario: Filter without matches
- **WHEN** the text filter is `zzz` and no row matches
- **THEN** the list shows `no models match "zzz"`

#### Scenario: Empty catalogue
- **WHEN** the catalogue lists no models at all
- **THEN** the provider panel shows that the proxy offers no models and names the refresh key

### Requirement: Models tab fits 80 columns
At a hub width of 80 columns the Models tab SHALL show the provider list, the rules panel and the model list together, with every line inside the frame; the focused model row SHALL show its full id up to 40 characters, its state and its reason, shortening the reason before the id. At wider widths the extra space SHALL go to the model list.

#### Scenario: 80 columns
- **WHEN** the hub is rendered 80 columns wide with `anthropic` selected and the cursor on `claude-opus-5-7-preview`, which is off by `− *-preview`
- **THEN** every line is exactly 80 columns wide and the focused row shows the full id and `− *-preview`

#### Scenario: Long reason
- **WHEN** a focused row's id is 36 characters and its reason does not fit beside it
- **THEN** the id is shown in full and the reason is cut with `…`
