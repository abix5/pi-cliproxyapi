## ADDED Requirements

### Requirement: Aliases are registered as selectable models
For every alias in the bridge catalogue the extension SHALL register a model `latest/<alias>` whose metadata (context window, max tokens, reasoning, input, cost) is copied from the resolved model, with a name that shows the current resolution, e.g. `Opus (latest: claude-opus-5-5)`.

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

#### Scenario: Alias cannot resolve
- **WHEN** a session selects `latest/fable` but the catalogue has no resolution for it
- **THEN** the extension leaves the model unchanged and shows a warning naming the alias
