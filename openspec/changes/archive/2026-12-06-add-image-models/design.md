# Design

## Context

`applyAll` (`src/apply.ts`) turns the selected catalogue ids of each built-in and custom provider into `ProviderModelConfig` chat entries and calls `pi.registerProvider(name, { api, baseUrl, apiKey, models })`. Pi's `ProviderConfig` already supports mixed operations. A model entry may be `type: "image"` with its own `api`, and the provider supplies `images: { [api]: { generateImages } }`. The pi-ai package ships no OpenAI-images adapter (only `openrouter-images` and `pi-image`), so the extension has to bring one.

The `/v1/models` listing and the current bridge catalogue carry no model type. The bridge returns chat metadata (`contextWindow`, `maxTokens`) even for `gpt-image-*`. The prototype `~/.pi/agent/extensions/lproxy-images.ts` showed that generations and edits work through the proxy with the subscription key. It was verified on 2026-12-06 with `gpt-image-2.5` and `gpt-image-2.6` from a fresh Pi session.

## Goals / Non-Goals

**Goals:**
- One registration path: selection stays as it is, and classification only decides the model's shape.
- The image adapter is self-contained: no new dependencies, only `fetch`/`FormData` from Node.

**Non-Goals:**
- Streaming or partial images, masks (`/images/edits` `mask`), `n > 1`, `background`/`output_format` options. Pi's `ImagesOptions` exposes only `aspectRatio` and `size`.
- Cost accounting for image tokens. Cost comes from the catalogue, and proxy models are 0 today.
- Changes to the bridge. Its optional type field is only read.

## Decisions

1. **Classification is a pure function `classifyModel(id, bridgeType?, override?)` in a new `src/image-models.ts`.** `apply.ts`, the hub row renderer and the alias resolver all call it, so the three surfaces cannot disagree. The id rule is a short fixed list (`gpt-image`, `dall-e`, `imagen` prefixes; an `image` dash segment), not a config default, so the config does not gain new keys. *Alternative:* a regex list in config. Rejected: it adds a setting nobody needs while `overrides[id].type` covers misses.

2. **Same provider, same id.** An image model is registered inside the provider it was selected under (`openai/gpt-image-2.6`), as an extra entry of the same `models` array. *Alternative:* a separate `<name>-images` provider. Rejected: model refs would change, and the provider-local filters, manual marks and hub grouping would have to be duplicated.

3. **Image API id `pi-cliproxyapi-openai-images`, model-level `api` and `baseUrl`.** For a built-in provider the provider-level `api` and `baseUrl` are computed exactly as in 0.6.0 from the first selected model (or `apiOverride`), image or not; a custom provider keeps its configured `api`. Either way every chat route stays unchanged when an image model comes first. (Review fix: an earlier draft took the first *chat* model's API, which could move the surviving chat models to another API and URL.) Image entries set `api: "pi-cliproxyapi-openai-images"` and `baseUrl: baseUrlFor("openai-responses", endpoint)` (the `/v1` root). They are registered with `images: { "pi-cliproxyapi-openai-images": { generateImages } }`. The key reaches the adapter as `options.apiKey`, resolved by Pi from the provider's `apiKey`. There is no file read in the adapter. *Alternative:* reuse `openrouter-images`. Rejected: it uses the chat-completions image modality, which the proxy does not serve for these models.

4. **Option mapping.** `aspectRatio` maps to `1024x1024` / `1536x1024` / `1024x1536` by comparing width with height, and to `auto` unless it is exactly two positive finite numbers. Quality comes from a `switch`, so property names such as `constructor` give no quality. Both requests use `redirect: "manual"`; a 3xx answer is an error result with its status, so exactly one request is sent and the key never goes to a redirect target. Error results use fixed messages only and carry no upstream value: exactly `HTTP <status>` for an HTTP error (the body is not read), `HTTP <status>` plus a fixed category for other received responses, or a fixed category (`redirect not followed`, `response unreadable`, `response is not JSON`, `no image data in response`, `Request failed`). No body or exception text is ever copied, so no spelling of the key can leak, and nothing encodes the key, so a malformed key cannot make error handling throw. The payload is read defensively: entries that are not objects with a string `b64_json` are skipped. (Review fixes: redact-then-clip was dropped after re-review showed Go-style `\u003c` and lowercase percent encodings defeat literal redaction; allowlisted `error.type` / `error.code` were dropped too, because a pattern-safe code can still hold the key hex- or base64url-encoded.) `size` `1K|2K|4K` maps to `quality` `low|medium|high`. OpenAI image models accept only these three sizes. Pi forbids pixel sizes in `size`, so quality is the only meaningful resolution knob. Edits send multipart `image[]` parts named by MIME type.

5. **Chat-only consumers filter by type.** The `RegisteredProvider` map that feeds `buildAliasProvider` and `reconcilePicker` keeps only chat entries. Image entries are registered with Pi but never enter that map. The alias resolver then sees an image target as absent, so the existing unresolved path handles it without a new branch.

6. **Hub marker.** The image marker is a dim `img` tag after the id, in the row's cause-icon area. Selection keys are unchanged.

7. **Backcompat golden.** `tests/apply-backcompat.golden.json` contains no image ids, so it stays byte-identical. A new golden case covers a listed image id.

8. **One catalogue lookup.** `catalogueEntry(discovery, provider, id)` in `src/image-models.ts` returns the provider's own entry, else the entry the proxy serves the id under (an explicit custom-group id that only a built-in provider lists). Classification, the image entry's input and the hub marker all read it, so a custom group and the built-in provider agree on such an id.

## Risks / Trade-offs

- [An id rule misclassifies a future chat model that has an `image` segment] → `overrides[id].type: "chat"` fixes it without a release. The hub marker makes the misclassification visible.
- [The proxy ignores `size` for some models; it was observed returning 1536x1024 for a 1024x1024 request] → documented as provider behaviour. The spec asserts only what is sent.
- [A user's session was on `openai/gpt-image-*` as a chat model] → it never worked as chat, so nothing real is lost. Release notes mention the move.
- [Pi older than 1.7 has no image-model registry; on 0.76 an image entry lands in the chat registry with no transport] → README and the 0.7.0 notes state that image models need Pi 1.7 or later. No runtime host detection, and the wildcard peer dependencies stay as they are.
- [Pi changes the `images` registration contract] → typecheck against `@earendil-works/pi-coding-agent` types, plus a headless child test that lists and calls an image model.

## Migration Plan

Release as 0.7.0. After `pi update`, the owner deletes `~/.pi/agent/extensions/lproxy-images.ts`. Until then the same models appear twice, under `lproxy-images/*` and `openai/*`, which is harmless. Rollback: reinstall 0.6.0. The side extension is deleted only after 0.7.0 is verified, so it is still there to fall back on.
