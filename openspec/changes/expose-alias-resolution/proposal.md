# Proposal

## Why

Other extensions cannot tell which concrete model a local alias such as `latest/opus` currently stands for. The alias is registered as its own Pi provider (`latest`) with no transport, and the only hint is the human display name `opus · now claude-opus-5-5`. pi-task-router routes to `latest/*` targets and must check the weekly quota of the concrete provider before choosing; asking quota for provider `latest` finds nothing, so its over-budget switch to the substitute never fires.

## What Changes

- Add a machine-readable, read-only alias resolution query on Pi's shared extension event bus (`pi.events`). A caller names a registered alias and receives the concrete `{provider, id}` the alias would bind right now, or `null`.
- The answer uses the same resolution the session pin uses (local picker targets, otherwise the legacy bridge-alias decision), without refreshing the catalogue, switching models or sending anything to the proxy.
- Document the event name and payload in the README as a public contract.

## Capabilities

### New Capabilities

### Modified Capabilities
- `alias-models`: adds a requirement that the current alias resolution is queryable by other extensions.

## Impact

- `src/aliases.ts` (shared resolve helper used by both the pin and the query), `index.ts` (register the `pi.events` listener), `README.md`.
- New test under `tests/` for the query.
- Consumer: pi-task-router change `budget-for-resolved-alias` depends on this contract and on a released version containing it.
