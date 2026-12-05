# Proposal

## Why

The proxy serves image-generation models (`gpt-image-1.5`, `gpt-image-2.5*`, `gpt-image-2.6*`) and answers `POST /v1/images/generations` and `/v1/images/edits` with the subscription key. The extension registers every catalogue model as a chat model. As a result these models show up in `/model` and cannot answer there. Pi's image surface (`models.getAvailableOfType("image")` / `models.generateImages()` in codemode, `ctx.modelRegistry.generateImages()` in extensions) sees none of them. Today the only way to use them is a hand-written side extension (`~/.pi/agent/extensions/lproxy-images.ts`) with a hard-coded model list. That workaround belongs in the package.

## What Changes

- Classify each catalogue model as `chat` or `image`. The order is: an optional per-model type field from the bridge catalogue, then a per-id `type` in the config `overrides`, then a built-in id rule (`gpt-image*`, `dall-e*`, `imagen*`, ids with an `image` dash segment).
- Register image models as Pi image models (`type: "image"`) under the same provider and id they would have had as chat models, such as `openai/gpt-image-2.6`. Each registration carries an image implementation that calls the proxy's OpenAI-compatible images endpoints.
- Text-only input calls `/images/generations`. Input with reference images calls `/images/edits`. `aspectRatio` maps to the nearest supported size. `1K`/`2K`/`4K` map to quality `low`/`medium`/`high`. Provider errors come back as an error result instead of a thrown exception.
- **BREAKING (visible):** image models no longer appear as chat models in `/model`. They are never alias targets (`latest/*`, local aliases) and never picker-group members.
- Include, exclude and manual selection work for image models exactly as for chat models.
- The hub Models tab marks image models so the user can tell them apart.
- Release as 0.7.0 with release notes. The notes tell users of the side extension to delete it.

## Capabilities

### New Capabilities
- `image-models`: classification of image-generation models, their registration as Pi image models, image generation and editing through the proxy, and their exclusion from chat-only surfaces.

### Modified Capabilities
- `model-filters`: "Explicit lists and absent pattern keys remain compatible" gains one more stated exception. Models classified as image are registered as image models, not chat models.

## Impact

- Code: `src/apply.ts` (split chat and image registration), `src/fetch-models.ts` (optional type field), `src/config.ts` (`overrides[id].type`), a new image-API module, `src/aliases.ts` / `src/local-picker.ts` (chat-only targets), the hub Models row rendering.
- Pi version: image models need Pi 1.7 or later (the version verified). README and release notes say so.
- Pi API used: `ProviderConfig.images`, `ProviderImageModelConfig` (`type: "image"`, `output`), image results per `@earendil-works/pi-ai` `AssistantImages`.
- Bridge: no change required. An optional `type` field is honoured if a future v2 catalogue sends it.
- Users: `openai/gpt-image-*` disappears from `/model` and appears in `models.getAvailableOfType("image")`.
