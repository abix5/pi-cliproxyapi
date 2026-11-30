# What Pi exposes when an alias is unresolved

Verified against installed `@earendil-works/pi-coding-agent` **1.7.0** (the dev dependency in this checkout resolves to 0.76.0). In `dist/core/extensions/types.d.ts`, `ModelSelectEvent` carries `type: "model_select"`, `model: Model<any>`, `previousModel: Model<any> | undefined`, and `source: "set" | "cycle" | "restore"`. It reports a selected model, not a lookup attempt. There is no rejected-model event. `session_start` exposes the effective `ctx.model`, not an unsuccessfully requested default.

Two offline CLI probes used an empty temporary HOME and agent directory, an extension recording activation, `session_start`, `model_select`, and `before_provider_request`, and a fetch recorder that rejected every request:

- `pi -ne -e <probe> --no-session --model my/never-served --mode json -p hi`: the probe activated; Pi exited 1 with `Model "my/never-served" not found`. No session or selection event and no fetch.
- Same invocation without `--model`, with `defaultProvider: "my"` and `defaultModel: "never-served"` in the temporary settings: session start reported `unknown/unknown`; no selection event, no fetch and no event naming the missing alias. Exit 1 with no usable credentials.

**Contract:** no extension warning on these rejections. Do not infer one from a fallback model. Never route an alias id to a provider as a substitute for pinning its concrete target.
