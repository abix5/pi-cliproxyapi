# model-filters Specification

## Purpose
Let each provider describe the models it registers with include and exclude glob patterns over the discovered catalogue, so a model enabled in CLIProxyAPI appears in Pi without being whitelisted a second time, while explicit model lists keep working unchanged.

## Requirements

### Requirement: Providers accept include and exclude pattern lists
Every entry of `builtinProviders` and `customProviders` in the user config SHALL accept two optional keys, `include` and `exclude`, each an array of glob patterns. An absent or empty list SHALL mean "no patterns". Surrounding whitespace of a pattern SHALL be trimmed and duplicate patterns within a list SHALL count once. An entry that is not a string, is empty after trimming, or is longer than 128 characters SHALL be ignored with one warning that names the provider, the key and the entry; the remaining patterns of the list SHALL still apply.

#### Scenario: Patterns on a built-in provider
- **WHEN** the config has `"anthropic": { "enabled": true, "models": [], "include": ["claude-opus-*"], "exclude": ["*-preview"] }`
- **THEN** the config loads without warnings and `anthropic` has one include pattern and one exclude pattern

#### Scenario: Patterns on a custom group
- **WHEN** the config has `"corp-glm": { "api": "openai-completions", "models": [], "include": ["glm-*"] }`
- **THEN** the config loads without warnings and `corp-glm` has one include pattern and no exclude patterns

#### Scenario: Invalid entry ignored
- **WHEN** a provider's `include` is `["gpt-*", 42, "  "]`
- **THEN** the pattern `gpt-*` applies, and one warning each is reported for `42` and for the blank entry

### Requirement: Patterns use a single-wildcard glob grammar
A pattern SHALL match a model id only when it matches the whole id. The character `*` SHALL match any run of characters, including an empty run and including `/`, `:`, `.` and `-`. Every other character SHALL match only itself, case-sensitively; there SHALL be no other wildcard, no negation prefix and no regular-expression syntax. A pattern without `*` SHALL match exactly one id. Matching MUST NOT evaluate the pattern as a regular expression and MUST complete in a number of steps bounded by the pattern length multiplied by the id length. A model id longer than 256 characters SHALL never match.

#### Scenario: Prefix pattern
- **WHEN** the pattern is `claude-opus-*`
- **THEN** it matches `claude-opus-5-5` and `claude-opus-5-6` and does not match `claude-sonnet-5-5`

#### Scenario: Suffix and middle wildcards
- **WHEN** the patterns are `*-preview` and `gpt-*-sol`
- **THEN** `*-preview` matches `claude-opus-5-6-preview`, and `gpt-*-sol` matches `gpt-6.1-sol` but not `gpt-6.1-terra`

#### Scenario: Wildcard alone
- **WHEN** the pattern is `*`
- **THEN** it matches every model id, including `openrouter/deepseek-chat` and `gemini-3:free`

#### Scenario: Other characters are literal
- **WHEN** the patterns are `gpt-5.2` and `glm-4.?`
- **THEN** `gpt-5.2` matches `gpt-5.2` but not `gpt-5x2`, and `glm-4.?` matches only the id `glm-4.?`

#### Scenario: Case matters
- **WHEN** the pattern is `minimax-*`
- **THEN** it does not match `MiniMax-M2`

#### Scenario: Pathological pattern
- **WHEN** the pattern `*a*a*a*a*a*a*b` is matched against an id of 256 `a` characters
- **THEN** the result is "no match", reached within the bounded number of steps and without running a regular expression

### Requirement: Manual marks are sparse provider-local exceptions
Both provider kinds SHALL accept an optional `manual` object keyed by literal concrete ids, not globs. Absent entries mean hand-on for members of the legacy `models` list (strings for built-ins, `.id` for custom objects), follow otherwise. `on` is the only hand mark (a pin); `follow` suppresses a legacy member’s implied on. There SHALL be no hand-off: only `exclude` turns a served model off. An `off` value written by an earlier unreleased build SHALL load as `follow`, without error and without changing any other key. Saving SHALL omit deviations equal to the legacy default and omit an empty map. Toggling SHALL preserve `models` order, duplicate entries and metadata; clearing a legacy mark SHALL NOT remove that entry or leave it with explicit ownership priority. Loading or saving unedited 0.5.0 lists SHALL NOT require a `manual` key.

#### Scenario: Clear a legacy mark without losing metadata
- **WHEN** a listed custom id with a context limit is cleared, saved and reloaded
- **THEN** its map entry is `follow`, its metadata and position are unchanged, and it participates in selection and ownership as an unmarked id

#### Scenario: Marks are literal and local
- **WHEN** a provider saves `manual: {"a*b":"on","__proto__":"on"}`
- **THEN** only those exact ids receive those marks in that provider; `ab`, other providers and object prototypes are unaffected

### Requirement: A provider registers explicit models plus pattern matches
For each eligible served id the extension SHALL use a pin (manual on, including implied legacy on) > exclude > include OR local alias winner OR kept > off. Kept means retained from the 0.5.0 registration snapshot or a successful binding. A suggestion selects nothing. Alias eligibility SHALL be computed separately: reject every excluded target before choosing the newest match, even if a pin makes an excluded concrete id selectable. Built-ins see their catalogue subset; custom pattern selection uses API-compatible pool candidates. Availability, provider enablement, API and ownership gates take precedence over marks. Registration SHALL preserve legacy list order/metadata and existing catalogue ordering for matches, use the same metadata sources and `overrides`, and count distinct ids. For configs without patterns, selected duplicate legacy list entries within a provider retain their 0.5.0 registration metadata/order; the UI still counts one id.

#### Scenario: A pin beats an exclude; only rules turn models off
- **WHEN** `v1` is excluded but pinned on, `v2` is included, and an alias `v*` covers `v1`–`v3`
- **THEN** `v1`, `v2` and the alias target `v3` are available; `v1` is not eligible for the alias; excluding `v3` moves the alias to `v2`; clearing the pin on `v1` lets the exclude turn it off

#### Scenario: Off marks from an unreleased build
- **WHEN** a saved config has `manual: {"listed":"off","stray":"off","pin":"on"}` where `listed` is in `models`
- **THEN** it loads with `listed` as `follow`, `stray` dropped and `pin` kept; `models`, `include`, `exclude` and metadata are unchanged

#### Scenario: Include adds matching models
- **WHEN** `anthropic` has `models: ["claude-haiku-5-5"]`, `include: ["claude-opus-*"]`, and the catalogue lists `claude-haiku-5-5`, `claude-opus-5-5`, `claude-opus-5-6` and `claude-sonnet-5-5` for it
- **THEN** `anthropic` is registered with `claude-haiku-5-5`, `claude-opus-5-5` and `claude-opus-5-6`

#### Scenario: Exclude removes pattern matches
- **WHEN** `anthropic` has `include: ["claude-opus-*"]`, `exclude: ["*-preview"]`, and the catalogue lists `claude-opus-5-6` and `claude-opus-5-7-preview`
- **THEN** `claude-opus-5-6` is registered and `claude-opus-5-7-preview` is not

#### Scenario: Explicit model survives an exclude
- **WHEN** `openai` has `models: ["gpt-6.1-sol"]`, `include: ["gpt-*"]`, `exclude: ["gpt-6.1-*"]`, and the catalogue lists `gpt-6.1-sol`, `gpt-6.1-terra` and `gpt-6.2-sol`
- **THEN** `gpt-6.1-sol` and `gpt-6.2-sol` are registered and `gpt-6.1-terra` is not

#### Scenario: Pattern cannot reach outside the provider's candidates
- **WHEN** `anthropic` has `include: ["*"]` and the catalogue lists `glm-4.7` only in the custom pool
- **THEN** `glm-4.7` is not registered under `anthropic`

#### Scenario: Incompatible API is not selected by a pattern
- **WHEN** the custom group `corp-claude` has `api: "anthropic-messages"`, `include: ["*"]`, and the custom pool lists `glm-4.7` with API `openai-completions`
- **THEN** `glm-4.7` is not registered under `corp-claude`

#### Scenario: Pattern-selected custom model takes catalogue metadata
- **WHEN** the custom group `corp-glm` has `include: ["glm-*"]` and the custom pool lists `glm-4.7` with a 200000-token context window
- **THEN** `corp-glm` registers `glm-4.7` with a 200000-token context window

### Requirement: Explicit lists and absent pattern keys remain compatible
When no provider has manual exceptions or `include` or `exclude` patterns, the registered providers, their models, the model order and the model metadata SHALL be identical to those of release 0.5.0 for the same config and catalogue, with three exceptions:
- local current and kept targets (`alias-models`) replace server family auto-allow;
- single ownership: a model listed explicitly in more than one custom group SHALL be registered only under the first of them in config order whose API can be registered (see "A model belongs to at most one custom group"), where 0.5.0 registered it under each. This holds for any listed id, whether or not the catalogue lists it in the custom pool;
- image classification: a selected model classified `image` (see `image-models`) SHALL be registered as an image model instead of a chat model. The chat models of the provider keep their 0.5.0 order and metadata.

The extension SHALL NOT introduce a default pattern: not when loading a config, not when creating one in the Settings tab, and not when saving from the hub. Saving the config SHALL NOT add `include` or `exclude` keys to a provider that has no patterns.

#### Scenario: Existing config
- **WHEN** a 0.5.0 config with `"anthropic": { "enabled": true, "models": ["claude-opus-5-5"] }` is loaded and applied against a catalogue that also lists `claude-opus-5-4` and `claude-sonnet-5-5`
- **THEN** in the absence of effective aliases, only the listed 5-5 is registered, with unchanged metadata and order

#### Scenario: Listed image model
- **WHEN** a 0.5.0 config lists `gpt-6.2-sol` and `gpt-image-2.5` under `openai.models`
- **THEN** `gpt-6.2-sol` is registered as a chat model exactly as in 0.5.0, and `gpt-image-2.5` is registered as an image model only

#### Scenario: Save does not add keys
- **WHEN** that config is opened in the hub, a model is marked on by hand, and the config is saved
- **THEN** the saved file contains no `include` and no `exclude` key

#### Scenario: Fresh setup
- **WHEN** the Settings tab creates a new config
- **THEN** no provider has any pattern and nothing is registered until the user selects models, adds a matching include or defines a resolving local alias

### Requirement: Newly served models that match a pattern appear without a config edit
Patterns SHALL be evaluated against the catalogue every time a catalogue is applied: at startup from the cached catalogue, after the background revalidation, on a hub refresh, on the periodic refresh, and on the revalidation that precedes an alias pin. A model that newly appears in the catalogue and is selected by a pattern SHALL be registered by that apply; a pattern-selected model the catalogue no longer lists SHALL no longer be registered. Evaluation SHALL NOT need network access beyond the catalogue fetch itself and SHALL NOT modify the config file. A hub refresh, the periodic refresh and the background revalidation SHALL apply the config as saved when the fetched catalogue arrives, not a copy read earlier: a save made while the hub is open or the request is in flight SHALL NOT be undone. While the hub holds unsaved edits, the refresh SHALL NOT register the draft, and the draft and the counted unsaved indicator SHALL be kept. When the saved proxy endpoint or key changed while the catalogue was being fetched, that catalogue SHALL NOT be applied.

#### Scenario: New version appears
- **WHEN** `anthropic` has `include: ["claude-opus-*"]`, `claude-opus-5-5` is registered, and a refreshed catalogue additionally lists `claude-opus-5-6`
- **THEN** `claude-opus-5-6` is registered after that refresh and the config file is byte-for-byte unchanged

#### Scenario: Model retired
- **WHEN** a refreshed catalogue no longer lists `claude-opus-5-4`, which was selected only by `claude-opus-*`
- **THEN** `claude-opus-5-4` is no longer registered

#### Scenario: Hub refresh with unsaved edits
- **WHEN** the saved config pins `pin` in `alpha`, the user unpins it in the hub without saving, and presses `r`
- **THEN** the refresh registers `pin` under `alpha` as saved, the draft still has it unpinned, and the frame still shows the counted unsaved indicator

#### Scenario: Hub refresh after a save made elsewhere
- **WHEN** the hub opened with `pin` pinned in `alpha`, has no unsaved edits, another session then saves `alpha` without `pin`, and the user presses `r`
- **THEN** `pin` is not registered under `alpha`

#### Scenario: Save during a periodic refresh
- **WHEN** a periodic refresh starts while `openai` has `include: ["gpt-*"]`, and before its catalogue arrives the user saves `include: ["gpt-6.2-*"]`
- **THEN** after the refresh only the `gpt-6.2-*` models are registered

#### Scenario: Headless run
- **WHEN** a JSON-mode child starts with a fresh discovery cache and `openai` has `include: ["gpt-*-sol"]`
- **THEN** the cached catalogue's matching models are registered without a network request

### Requirement: Filters never move a session to another model
Adding, removing or re-evaluating patterns SHALL only change which models are registered. The extension SHALL NOT switch the model of any session because a pattern selected a newer model. A session running on a concrete model SHALL keep it for as long as that model stays selected and the proxy serves it.

#### Scenario: Newer version registered mid-session
- **WHEN** a session runs on `claude-opus-5-5`, `anthropic` has `include: ["claude-opus-*"]`, and a refresh registers `claude-opus-5-6`
- **THEN** the session keeps running on `claude-opus-5-5`

#### Scenario: Resume keeps the pinned version
- **WHEN** a session pinned to `gpt-6.2-sol` is resumed after `gpt-6.3-sol` appeared, and `openai` has `include: ["gpt-*-sol"]` while the proxy still serves both
- **THEN** the resumed session runs on `gpt-6.2-sol`

### Requirement: A built-in provider is registered when its list or its patterns select a model
A built-in provider with `enabled: true` SHALL register if any served row is selected after resolving hand marks, patterns, local aliases and kept candidates. If none are selected, report the provider as skipped with a reason. `enabled: false` SHALL block registration from every source and saving an alias or hand mark SHALL NOT flip that flag.

#### Scenario: Patterns only
- **WHEN** `openai` has `enabled: true`, `models: []`, `include: ["gpt-*"]`, and the catalogue lists `gpt-6.1-sol` for it
- **THEN** `openai` is registered with `gpt-6.1-sol`

#### Scenario: Disabled provider
- **WHEN** `openai` has `enabled: false` and `include: ["*"]`
- **THEN** `openai` is not registered

#### Scenario: Nothing selected
- **WHEN** `openai` has `enabled: true`, `include: ["o9-*"]`, and no catalogue model matches
- **THEN** `openai` is not registered and the apply report lists it as skipped with a reason

### Requirement: A model belongs to at most one custom group
A model SHALL be registered under at most one supported custom group. Among eligible claims, effective hand-on takes priority, with ties in config order. This includes legacy hand-on entries for served ids outside the custom pool. An unmarked legacy entry provides metadata but no hand-on claim. Among non-manual claims on compatible pool ids, use ordinal group-name order. A group whose API cannot register owns nothing; show `unsupported API` rather than `in <group>`. Other losing claimants SHALL show the owner.

#### Scenario: Explicit listing beats a pattern
- **WHEN** `corp-a` has `include: ["*"]` and `corp-glm` lists `glm-4.7` explicitly
- **THEN** `glm-4.7` is registered under `corp-glm` only

#### Scenario: Two patterns match
- **WHEN** `corp-a` has `include: ["glm-*"]`, `corp-b` has `include: ["*"]`, and the custom pool lists `glm-4.7`
- **THEN** `glm-4.7` is registered under `corp-a` only

#### Scenario: Listed explicitly in two groups
- **WHEN** the config, without any pattern, has `corp-z` listing `glm-4.7` and then `corp-a` listing `glm-4.7` and `glm-5`
- **THEN** `glm-4.7` is registered under `corp-z` only, `corp-a` registers `glm-5`, and in `corp-a` the `glm-4.7` row is off with the reason `in corp-z`

#### Scenario: Listed in two groups but not in the custom pool
- **WHEN** the config, without any pattern, has `corp-a` and then `corp-b` both listing `claude-opus-5-5`, which the catalogue serves but lists only under the built-in `anthropic`
- **THEN** `claude-opus-5-5` is registered under `corp-a` only, and in `corp-b` its row is off with the reason `in corp-a`

#### Scenario: The first listing group cannot register
- **WHEN** `corp-a` has `api: "google-generative-ai"` and lists `glm-4.7`, and `corp-b`, which comes after it in config order and can register, also lists `glm-4.7`
- **THEN** `glm-4.7` is registered under `corp-b`, and in `corp-a` its row is off with the reason `unsupported API`

### Requirement: discoveryExcludes keeps its meaning and precedes provider filters
The top-level `discoveryExcludes` list SHALL keep its 0.5.0 behaviour and default (`["*:*"]`): it removes matching ids from the catalogue the extension builds itself from the proxy's plain model listing, and it uses the same glob grammar as provider patterns. Provider `include` and `exclude` patterns SHALL select only from the resulting catalogue, so an id removed by `discoveryExcludes`, or omitted by the bridge's own catalogue, SHALL NOT be registered by any `include` pattern. A provider's `exclude` list SHALL affect that provider only and SHALL NOT change the catalogue. The extension SHALL NOT deprecate, rewrite or merge `discoveryExcludes`.

#### Scenario: Fallback listing
- **WHEN** only the plain model listing answers, `discoveryExcludes` is `["*:*"]`, the listing contains `gemini-3:free` and `gemini-3`, and the group `corp-gemini` has `include: ["gemini-*"]`
- **THEN** `gemini-3` is registered and `gemini-3:free` is not

#### Scenario: Same result as before for the default exclude
- **WHEN** the plain model listing contains `a:b`, `ab` and `x:y:z` and `discoveryExcludes` is `["*:*"]`
- **THEN** `a:b` and `x:y:z` are removed from the catalogue and `ab` is kept, as in 0.5.0

#### Scenario: Provider exclude is local
- **WHEN** `corp-a` has `exclude: ["glm-*"]` and `corp-glm` has `include: ["glm-*"]`
- **THEN** `glm-4.7` is registered under `corp-glm`

### Requirement: Filter results can be inspected
The hub's Diagnostics tab SHALL list, for every provider that has patterns, each `include` and `exclude` pattern with the number of that provider's candidates it matches in the current catalogue, SHALL mark a pattern that matches nothing as a warning, and SHALL name every custom-pool model a group matched by pattern but did not register because another group owns it. The check and its Selected details SHALL distinguish raw matches from effective changes and explain alias/kept winners where relevant. It SHALL also show the configured `discoveryExcludes` and whether they were applied to the current catalogue.

#### Scenario: Dead pattern
- **WHEN** `openai` has `include: ["gpt-*", "o9-*"]` and the catalogue lists three `gpt-` models and no `o9-` model
- **THEN** Diagnostics shows `gpt-*` with 3 matches and `o9-*` with 0 matches marked as a warning

#### Scenario: Model owned by another group
- **WHEN** `corp-b` matches `glm-4.7` by pattern but `corp-a` registers it
- **THEN** Diagnostics names `glm-4.7` under `corp-b` as owned by `corp-a`

#### Scenario: Bridge catalogue
- **WHEN** the catalogue came from the bridge
- **THEN** Diagnostics shows the configured `discoveryExcludes` as not applied to this catalogue
