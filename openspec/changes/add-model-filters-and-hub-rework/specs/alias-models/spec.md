# Spec Delta

## MODIFIED Requirements

### Requirement: Aliases are registered as selectable models
For every alias in the bridge catalogue whose resolved model this extension registers (an explicitly listed model, a model selected by an `include` pattern, or a version of an allowed family, see below) the extension SHALL register a model `latest/<alias>` whose metadata (context window, max tokens, reasoning, input, cost) is copied from the resolved model, with a name that shows the current resolution, e.g. `Opus (latest: claude-opus-5-5)`. An alias whose resolved model is not registered — including one removed by an `exclude` pattern — SHALL NOT be registered.

#### Scenario: Alias listed
- **WHEN** the catalogue resolves `opus` to `claude-opus-5-5`
- **THEN** `/model` lists `latest/opus` named `Opus (latest: claude-opus-5-5)` with that model's context window

#### Scenario: No aliases from the bridge
- **WHEN** the bridge publishes no `aliases`
- **THEN** no `latest/*` models are registered

#### Scenario: Alias target selected by a pattern
- **WHEN** `anthropic` has no listed models and `include: ["claude-opus-*"]`, and the catalogue resolves `opus` to `claude-opus-5-6`
- **THEN** `claude-opus-5-6` is registered and `/model` lists `latest/opus` named `Opus (latest: claude-opus-5-6)`

#### Scenario: Alias target excluded
- **WHEN** `anthropic` has `include: ["claude-opus-*"]` and `exclude: ["claude-opus-5-6"]`, and the catalogue resolves `opus` to `claude-opus-5-6`
- **THEN** `claude-opus-5-6` is not registered and `latest/opus` is not listed

### Requirement: New versions of an allowed family are allowed automatically
When the models a built-in provider selects — its explicit model list together with the models its `include` patterns select — contain at least one model matching an alias's published `pattern`, the alias target and every other version of that family the proxy serves that is not older than the oldest selected one SHALL be registered and selectable even if they are neither listed nor matched by an `include` pattern, unless they match one of the provider's `exclude` patterns. Aliases whose family has no selected model SHALL NOT be registered. A `pattern` SHALL be used only when it is inside a safe grammar (anchored `^…$`, literals, `\d+`, `(\d+)`, flat optional groups `(?:…)?`); any other pattern SHALL be ignored with a single warning, and its family is then not auto-allowed.

#### Scenario: New Opus version appears
- **WHEN** the whitelist contains `claude-opus-5-5` and the bridge resolves `opus` to `claude-opus-5-6`
- **THEN** `latest/opus` is listed and pins `claude-opus-5-6`, which is registered even though it is not whitelisted

#### Scenario: Family not allowed
- **WHEN** no whitelisted model matches the `fable` pattern
- **THEN** `latest/fable` is not registered

#### Scenario: Unsafe pattern
- **WHEN** the catalogue publishes `^(a+)+$` as an alias pattern
- **THEN** the pattern is rejected without being run, one warning is logged, and only whitelisted models are registered

#### Scenario: Family allowed by an include pattern
- **WHEN** `openai` has no listed models and `include: ["gpt-6.1-sol"]`, the proxy serves `gpt-6.1-sol` and `gpt-6.2-sol`, and the bridge resolves `gpt-sol` to `gpt-6.2-sol` with a family pattern both match
- **THEN** `gpt-6.2-sol` is registered and `latest/gpt-sol` pins it

#### Scenario: Excluded version is not auto-allowed
- **WHEN** the whitelist contains `claude-opus-5-5`, `exclude` is `["claude-opus-5-6"]`, and the proxy serves `claude-opus-5-6` and `claude-opus-5-7`, with `opus` resolved to `claude-opus-5-7`
- **THEN** `claude-opus-5-7` is registered, `claude-opus-5-6` is not, and `latest/opus` pins `claude-opus-5-7`
