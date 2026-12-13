# alias-models Specification

## Purpose
Offer latest/<family> models that resolve to the newest model of an allowed family and pin the concrete version for the lifetime of a session, so new sessions get new versions without breaking the prompt cache.

## Requirements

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
- **THEN** warn with its name and `/cliproxy → 2 Aliases`; do not select it or dispatch a request by its local name

#### Scenario: Pi does not expose the rejection
- **WHEN** Pi rejects an unresolved default or agent selection without exposing a rejected-alias event to the extension
- **THEN** there is no extension warning for that request and no request is forwarded under the local alias name

### Requirement: Bound targets stay available after the alias moves
A successful alias binding SHALL record its concrete target and originating alias in durable local state separate from the configuration. If the target later loses to a newer version, keep it registered while served unless excluded. An exclude SHALL suppress registration, not erase history; removing it SHALL restore kept eligibility. On first upgrade the extension SHALL also retain then-registered 0.5.0 concrete versions, even without a recorded binding. Where retention is the only reason, show `kept` for a migration seed or `kept · was <alias>` for a known binding. Refresh alone SHALL NOT create bindings or move a running session.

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
- **WHEN** the user excludes a kept-only model and saves
- **THEN** it is not reintroduced by retention on the next refresh or restart; removing that exclude permits retention without a new binding

### Requirement: Current alias resolution is queryable by other extensions

The extension SHALL listen on the shared extension event bus channel `pi-cliproxyapi:resolve-alias`. The payload SHALL carry `alias` (a full `<prefix>/<id>` name) and a `respond` callback. The extension SHALL call `respond` synchronously, during the emit, exactly once with `{provider, id}` naming the concrete model the session pin would bind for that alias at that moment, or with `null` when the name is not a registered alias (including an alias another extension has since unregistered from the live registry), does not resolve, or its target is missing from the current session's live model registry or has no configured credentials there (the pin would bind nothing). Before the extension has received its first session event it SHALL answer `null`. A responder that throws or returns a rejected promise MUST NOT produce an unhandled error. The query MUST NOT refresh the catalogue, switch the session model, record a binding or send any request to the proxy. Malformed payloads SHALL be ignored without throwing. The channel name and payload shape are a public contract documented in the README.

#### Scenario: Resolved alias
- **WHEN** local `latest/opus` resolves to `anthropic/claude-opus-5-5` and another extension emits `pi-cliproxyapi:resolve-alias` with `alias: "latest/opus"`
- **THEN** `respond` is called once, during the emit, with `{provider: "anthropic", id: "claude-opus-5-5"}`, and the current session model is unchanged

#### Scenario: Not an alias or unresolved
- **WHEN** the query names `anthropic/claude-opus-5-5`, an unknown `latest/nope`, or an alias that currently picks nothing
- **THEN** `respond` is called once with `null`

#### Scenario: Query matches what the pin binds
- **WHEN** the alias advances to a newer target after a catalogue refresh
- **THEN** a later query returns the new target, the same one a subsequent selection of the alias binds

#### Scenario: Malformed payload
- **WHEN** the payload lacks `respond` or `alias` is not a string
- **THEN** nothing is thrown into the emitter and no state changes

#### Scenario: Target missing from the live registry
- **WHEN** the alias resolves in the catalogue but the current session's model registry has no such concrete model
- **THEN** `respond` is called with `null`, matching a pin that leaves the alias unbound

#### Scenario: Target listed without credentials
- **WHEN** the concrete target is in the registry but has no configured credentials
- **THEN** `respond` is called with `null`, matching a pin that Pi refuses to switch
