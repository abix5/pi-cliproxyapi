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
Starting on or selecting any registered local alias SHALL switch to its concrete provider and id and persist that selection in the session. When the catalogue is older than 30 minutes, the extension SHALL attempt revalidation before binding, waiting at most eight seconds. A resumed session SHALL keep its concrete model rather than re-resolve the alias. The extension SHALL warn about a rejected request for an unregistered alias only if Pi exposes that request through its extension API. No failure SHALL result in sending a local alias id to the proxy.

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
- **THEN** warn with its name and `/cliproxy → Models → provider’s Aliases block`; do not select it or dispatch a request by its local name

#### Scenario: Pi does not expose the rejection
- **WHEN** Pi rejects an unresolved default or agent selection without exposing a rejected-alias event to the extension
- **THEN** there is no extension warning for that request and no request is forwarded under the local alias name

## REMOVED Requirements

### Requirement: New versions of an allowed family are allowed automatically
**Reason**: A server family or suggestion is not user consent to register every later version.

**Migration**: Import effective legacy aliases and seed binding history once with every concrete version then registered by 0.5.0. Thereafter only current targets and retained versions are enabled by this mechanism, not every new intermediate family member. Users who want the whole family can add an include rule.

## ADDED Requirements

### Requirement: Bound targets stay available after the alias moves
A successful alias binding SHALL record its concrete target and originating alias in durable local state separate from the configuration. If the target later loses to a newer version, keep it registered while served unless excluded or manually turned off. A hand-off SHALL suppress registration, not erase history; clearing it SHALL restore kept eligibility. On first upgrade the extension SHALL also retain then-registered 0.5.0 concrete versions, even without a recorded binding. Where retention is the only reason, show `kept` for a migration seed or `kept · was <alias>` for a known binding. Refresh alone SHALL NOT create bindings or move a running session.

#### Scenario: Imported name outside the suggestion table
- **WHEN** a previously selectable non-suggestion has been imported with a usable server-supplied glob or an exact-id fallback
- **THEN** resolve that definition locally, under its old picker name, without using later server alias resolutions or forwarding the picker id

#### Scenario: Resume on a legacy family-only version
- **WHEN** the old family rule registered 5-5, 5-6 and 5-7, an existing session selected 5-6 and the new local alias resolves to 5-7
- **THEN** after migration and restart 5-6 is still registered as `kept`, the old session resumes on 5-6, and a new alias session binds 5-7

#### Scenario: Bound versus merely observed
- **WHEN** after migration an alias binds 5-5, advances past a newly served, never-bound 5-6 and now points at 5-7
- **THEN** 5-5 is kept across restart, 5-7 is current, and 5-6 is not enabled by this alias

#### Scenario: Opt out of retention
- **WHEN** the user turns off a kept-only model after seeing the resume warning and saves
- **THEN** it is not reintroduced by retention on the next refresh or restart; clearing that mark again permits retention without a new binding
