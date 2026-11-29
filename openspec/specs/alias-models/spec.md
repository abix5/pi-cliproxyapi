# alias-models Specification

## Purpose
Offer latest/<family> models that resolve to the newest model of an allowed family and pin the concrete version for the lifetime of a session, so new sessions get new versions without breaking the prompt cache.

## Requirements

### Requirement: Aliases are registered as selectable models
For every alias in the bridge catalogue whose resolved model this extension registers (a whitelisted model, or a version of an allowed family, see below) the extension SHALL register a model `latest/<alias>` whose metadata (context window, max tokens, reasoning, input, cost) is copied from the resolved model, with a name that shows the current resolution, e.g. `Opus (latest: claude-opus-5-5)`.

#### Scenario: Alias listed
- **WHEN** the catalogue resolves `opus` to `claude-opus-5-5`
- **THEN** `/model` lists `latest/opus` named `Opus (latest: claude-opus-5-5)` with that model's context window

#### Scenario: No aliases from the bridge
- **WHEN** the bridge publishes no `aliases`
- **THEN** no `latest/*` models are registered

### Requirement: Selecting an alias pins the concrete model for the session
When a session starts with, or switches to, a `latest/*` model, the extension SHALL switch the session to the resolved concrete model (provider and id as registered by this extension). A resumed session SHALL keep the concrete model it was pinned to even if a newer one exists.

#### Scenario: New session with alias default
- **WHEN** the default model is `latest/opus` and a new session starts while `opus` resolves to `claude-opus-5-5`
- **THEN** the session runs on `claude-opus-5-5` and stays on it after `claude-opus-5-6` appears

#### Scenario: Next session gets the newest
- **WHEN** `claude-opus-5-6` is registered and a new session starts with default `latest/opus`
- **THEN** the new session runs on `claude-opus-5-6`

#### Scenario: Resume after the alias advanced
- **WHEN** a session was pinned to `gpt-6.2-sol`, Pi restarts, and `gpt-sol` now resolves to `gpt-6.3-sol` while the proxy still serves `gpt-6.2-sol`
- **THEN** the resumed session runs on `gpt-6.2-sol` and a new session runs on `gpt-6.3-sol`

#### Scenario: Bridge catalogue down, model listing up
- **WHEN** the bridge's catalogue routes fail but `/v1/models` answers, and a cached resolution of `gpt-sol` exists
- **THEN** the cached aliases are kept with their original age and a new session with `latest/gpt-sol` is pinned to the cached target

#### Scenario: Alias cannot resolve
- **WHEN** a session selects `latest/fable` but the catalogue has no resolution for it
- **THEN** the extension leaves the model unchanged and shows a warning naming the alias

### Requirement: New versions of an allowed family are allowed automatically
When the builtin provider's model whitelist contains at least one model matching an alias's published `pattern`, the alias target and every other version of that family the proxy serves that is not older than the oldest whitelisted one SHALL be registered and selectable even if they are not in the whitelist themselves. Aliases whose family has no whitelisted model SHALL NOT be registered. A `pattern` SHALL be used only when it is inside a safe grammar (anchored `^…$`, literals, `\d+`, `(\d+)`, flat optional groups `(?:…)?`); any other pattern SHALL be ignored with a single warning, and its family is then not auto-allowed.

#### Scenario: New Opus version appears
- **WHEN** the whitelist contains `claude-opus-5-5` and the bridge resolves `opus` to `claude-opus-5-6`
- **THEN** `latest/opus` is listed and pins `claude-opus-5-6`, which is registered even though it is not whitelisted

#### Scenario: Family not allowed
- **WHEN** no whitelisted model matches the `fable` pattern
- **THEN** `latest/fable` is not registered

#### Scenario: Unsafe pattern
- **WHEN** the catalogue publishes `^(a+)+$` as an alias pattern
- **THEN** the pattern is rejected without being run, one warning is logged, and only whitelisted models are registered
