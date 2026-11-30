# Spec Delta

## MODIFIED Requirements

### Requirement: Aliases are registered as selectable models
The extension SHALL register a selectable model for each resolved local alias, grouped under one Pi provider per alias prefix. The picker name SHALL be `<id> · now <target>` and metadata (context window, max tokens, reasoning, input and cost) SHALL be copied from the concrete target. Suggestions and unresolved aliases SHALL NOT be registered or forwarded to the server.

#### Scenario: Alias listed
- **WHEN** local `latest/opus` resolves to `claude-opus-5-5`
- **THEN** `/model` lists `latest/opus` named `opus · now claude-opus-5-5` with the target metadata

#### Scenario: No aliases from the bridge
- **WHEN** the bridge publishes no aliases and local `my/cheap` resolves
- **THEN** `my/cheap` is registered; with no local definitions there are no alias providers

### Requirement: Selecting an alias pins the concrete model for the session
Starting on or selecting any registered local alias SHALL switch to its concrete provider and id and persist that selection in the session. When the catalogue is older than 30 minutes, the extension SHALL attempt revalidation before binding, waiting at most eight seconds. A resumed session SHALL keep its concrete model rather than re-resolve the alias. No failure SHALL result in sending a local alias id to the proxy.

#### Scenario: New session with alias default
- **WHEN** the default is `latest/opus` resolving to `claude-opus-5-5`
- **THEN** the session runs on that concrete id and stays there when 5-6 appears

#### Scenario: Next session gets the newest
- **WHEN** 5-6 is now the eligible latest
- **THEN** a new session starting on latest/opus binds 5-6

#### Scenario: Resume after the alias advanced
- **WHEN** a session bound gpt-6.2-sol and the proxy still serves it after restart
- **THEN** the resumed session uses 6.2 while a new session using the alias binds the newer eligible target

#### Scenario: Bridge catalogue down, model listing up
- **WHEN** a fallback catalogue still provides eligible concrete candidates for a local rule
- **THEN** selection resolves locally from available evidence, without using the bridge alias resolution as a routing fallback

#### Scenario: Alias cannot resolve
- **WHEN** a requested alias is unresolved and the request is visible to the extension
- **THEN** warn with its name and `/cliproxy → Aliases`; do not select it or dispatch a request by its local name

## REMOVED Requirements

### Requirement: New versions of an allowed family are allowed automatically
**Reason**: A server family or suggestion is not user consent to register every later version.

**Migration**: Import effective legacy aliases once. Current targets and actually bound versions remain selectable, not every intermediate family member. Users who want the whole family can add an include rule.

## ADDED Requirements

### Requirement: Bound targets stay available after the alias moves
A successful alias binding SHALL record its concrete target and originating alias in durable local state separate from the configuration. If the target later loses to a newer version, keep it registered while served unless the user turns it off. Where retention is the only reason the row SHALL say `kept · was <alias>`. Refresh alone SHALL NOT create bindings or move a running session.

#### Scenario: Bound versus merely observed
- **WHEN** an alias binds 5-5, advances past unused 5-6 and now points at 5-7
- **THEN** 5-5 is kept across restart, 5-7 is current, and 5-6 is not enabled by this alias

#### Scenario: Opt out of retention
- **WHEN** the user turns off a kept-only model after seeing the resume warning and saves
- **THEN** it is not reintroduced by retention on the next refresh or restart
