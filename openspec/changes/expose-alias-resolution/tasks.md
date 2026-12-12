# Tasks

## 1. Shared resolution

- [x] 1.1 In `src/aliases.ts`, extract the target lookup the pin performs (local picker `targets` when a picker exists, otherwise `pinDecision` resolved target) into one exported pure function returning `{provider, id} | null`, reading the same state the pin reads (the pin's own code path is left unchanged to avoid regressions in its refresh/dir checks). Verify: existing alias pin tests pass unchanged (`npm test`).

## 2. Event-bus query

- [x] 2.1 In `index.ts`, register a `pi.events.on("pi-cliproxyapi:resolve-alias", …)` listener that validates the payload, calls `respond` synchronously exactly once with the shared function's result, and swallows malformed payloads. Verify: new `tests/alias-resolve-event.test.ts` covers resolved alias, non-alias, unresolved alias, advanced target after a picker update, `respond` called synchronously within `emit`, no `setModel`/binding/network call, and malformed payloads; `npm test` passes.
- [x] 2.2 Document the channel, payload and synchronous-answer guarantee in `README.md` (Local model aliases section) (the repo keeps no CHANGELOG). Verify: README section present; `npm test` and `npm run check:child` pass.
