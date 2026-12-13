## ADDED Requirements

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
