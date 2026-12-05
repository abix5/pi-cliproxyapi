# Spec Delta

## Purpose

Makes the image-generation models served by the proxy usable through Pi's image-model surface, and keeps them out of chat-only surfaces where they cannot answer.

## ADDED Requirements

### Requirement: Catalogue models are classified as chat or image
Every served model id SHALL be classified as `chat` or `image` before registration. The first applicable source SHALL decide:
1. a per-model type field of `image` or `chat` in the bridge catalogue entry;
2. an `overrides[<id>].type` of `"image"` or `"chat"` in the user config;
3. the built-in id rule: an id SHALL be `image` when, case-insensitively, it starts with `gpt-image`, `dall-e` or `imagen`, or it contains `image` as a whole dash-separated segment.

Every other id SHALL be `chat`. An unknown value in the bridge field or in `overrides[<id>].type` SHALL be ignored, and the next source SHALL decide.

#### Scenario: Codex image ids
- **WHEN** the catalogue lists `gpt-image-2.6`, `gpt-image-2.5-flare` and `gpt-6.2-sol` with no type field and no override
- **THEN** both `gpt-image-*` ids are classified `image` and `gpt-6.2-sol` is classified `chat`

#### Scenario: Override wins over the id rule
- **WHEN** the config sets `"overrides": { "gemini-2.5-flash-image": { "type": "chat" } }`
- **THEN** that id is classified `chat` even though it has an `image` segment

#### Scenario: Override marks an unknown name
- **WHEN** the config sets `"overrides": { "vendor-painter-1": { "type": "image" } }` and the catalogue serves it
- **THEN** that id is classified `image`

#### Scenario: Bridge type wins
- **WHEN** a catalogue entry for `gpt-image-2.6` carries type `chat` and the config has no override for it
- **THEN** that id is classified `chat`

### Requirement: Image models are registered as Pi image models
A selected model classified `image` SHALL be registered under the same Pi provider and the same id it would have had as a chat model. It SHALL be registered as an image model with output `image` and the catalogue's input modalities, defaulting to `text` and `image`. It SHALL NOT be registered as a chat model. Selection SHALL be decided before classification, using the same explicit lists, `manual` marks, `include` and `exclude` patterns as for chat models. A provider that selects only image models SHALL still be registered.

#### Scenario: Listed in the legacy models list
- **WHEN** `builtinProviders.openai.models` lists `gpt-6.2-sol` and `gpt-image-2.6`, and the proxy serves both
- **THEN** `openai/gpt-6.2-sol` is a chat model in `/model`, `openai/gpt-image-2.6` is returned by `models.getAvailableOfType("image")`, and `openai/gpt-image-2.6` is absent from `/model`

#### Scenario: Selected by pattern
- **WHEN** the openai provider has `include: ["gpt-image-*"]` and the proxy starts serving `gpt-image-2.7`
- **THEN** after the next catalogue apply `openai/gpt-image-2.7` is available as an image model without a config edit

#### Scenario: Excluded
- **WHEN** the openai provider has `exclude: ["gpt-image-1*"]`
- **THEN** `gpt-image-1.5` is registered neither as an image model nor as a chat model

### Requirement: Image generation goes through the proxy
Generating with a registered image model SHALL send one request to the proxy endpoint with the configured proxy key:
- When the input holds only text, it SHALL post the joined text as the prompt to `/images/generations`.
- When the input holds at least one image block, it SHALL post the prompt and every image to `/images/edits`.

`aspectRatio` SHALL map to `1024x1024` for a square ratio, to `1536x1024` for a wider ratio and to `1024x1536` for a taller ratio. Without `aspectRatio`, the size SHALL be `auto`. `size` values `1K`, `2K` and `4K` SHALL map to quality `low`, `medium` and `high`. Any other `size` SHALL send no quality. Every returned image SHALL be an image block with the response's output format as MIME type, PNG by default.

#### Scenario: Text to image
- **WHEN** a script calls `generateImages` on `openai/gpt-image-2.6` with a text prompt and `{ aspectRatio: "1:1", size: "1K" }`
- **THEN** the proxy receives `/images/generations` with size `1024x1024` and quality `low`, and the result has `stopReason: "stop"` and at least one image block

#### Scenario: Edit with a reference image
- **WHEN** the input holds a text block and an image block
- **THEN** the proxy receives `/images/edits` carrying that image, and the result has `stopReason: "stop"` and an image block

### Requirement: Image errors are results, not exceptions
An HTTP error, a response without image data, a network failure or an unreadable key SHALL produce a result with `stopReason: "error"` and an `errorMessage`. The message SHALL include the HTTP status and at most 500 characters of the response body when one exists. An aborted request SHALL produce `stopReason: "aborted"`. The key SHALL never appear in the message.

#### Scenario: Proxy rejects the request
- **WHEN** the proxy answers 400 with a JSON error body
- **THEN** the result is `stopReason: "error"` with an `errorMessage` that starts with `HTTP 400` and no image blocks

### Requirement: Image models stay out of chat-only surfaces
An image model SHALL NOT be a target of a local alias or of a `latest/*` alias, and SHALL NOT be added to any picker group. An alias whose resolved target is classified `image` SHALL be treated as unresolved.

#### Scenario: Alias pointing at an image model
- **WHEN** a local alias `my/paint` resolves to `gpt-image-2.6`
- **THEN** `my/paint` is not registered, and the existing unresolved-alias reporting covers it

### Requirement: The hub marks image models
The hub Models tab SHALL list image models in their provider like any other served model. Their rows SHALL be visibly marked as image models. Hand marks and rule previews SHALL work on them unchanged.

#### Scenario: Image row in Models
- **WHEN** the Models tab shows the openai provider with `gpt-image-2.6` served
- **THEN** its row carries the image marker, and Space toggles its hand mark like on a chat row
