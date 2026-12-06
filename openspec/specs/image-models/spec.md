# image-models Specification

## Purpose
Makes the image-generation models served by the proxy usable through Pi's image-model surface, and keeps them out of chat-only surfaces where they cannot answer.

## Requirements

### Requirement: Catalogue models are classified as chat or image
Every served model id SHALL be classified as `chat` or `image` before registration. The first applicable source SHALL decide:
1. a per-model type field of `image` or `chat` in the model's bridge catalogue entry. That entry is the provider's own entry (its built-in list, or the custom pool for a custom group). For an id the provider's own catalogue does not list, such as an id a custom group lists explicitly that only a built-in provider serves, it is the entry under which the proxy serves the id. The same entry supplies the image model's input modalities, and apply, the alias resolver and the hub marker SHALL use the same entry;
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

#### Scenario: Explicit custom id served by a built-in provider
- **WHEN** a custom group lists `opaque-paint` explicitly, the custom pool does not list it, and the built-in `openai` entry for it carries type `image` and input `["text"]`
- **THEN** `opaque-paint` is classified `image` in that custom group too, is registered there with input `["text"]`, and its hub row carries the image marker

### Requirement: Image models are registered as Pi image models
A selected model classified `image` SHALL be registered under the same Pi provider and the same id it would have had as a chat model. For a built-in provider, the provider-level API and base URL, and with them the route of every chat model of the provider, SHALL be computed as in 0.6.0 from the first selected model (or `apiOverride`), whether that model is classified `image` or not. A custom provider SHALL keep its configured `api` and the base URL derived from it. In both cases image entries carry their own model-level API and base URL. Image entries SHALL NOT cause a provider to be skipped that 0.6.0 registered. It SHALL be registered as an image model with output `image` and the catalogue's input modalities, defaulting to `text` and `image`. It SHALL NOT be registered as a chat model. Selection SHALL be decided before classification, using the same explicit lists, `manual` marks, `include` and `exclude` patterns as for chat models. A provider that selects only image models SHALL still be registered.

#### Scenario: Listed in the legacy models list
- **WHEN** `builtinProviders.openai.models` lists `gpt-6.2-sol` and `gpt-image-2.6`, and the proxy serves both
- **THEN** `openai/gpt-6.2-sol` is a chat model in `/model`, `openai/gpt-image-2.6` is returned by `models.getAvailableOfType("image")`, and `openai/gpt-image-2.6` is absent from `/model`

#### Scenario: Selected by pattern
- **WHEN** the openai provider has `include: ["gpt-image-*"]` and the proxy starts serving `gpt-image-2.7`
- **THEN** after the next catalogue apply `openai/gpt-image-2.7` is available as an image model without a config edit

#### Scenario: Image model listed first
- **WHEN** a built-in provider's list starts with an image model whose catalogue API differs from that of the chat model listed after it
- **THEN** the chat model is registered with the same API and the provider with the same base URL as when the first model is a chat model

#### Scenario: Excluded
- **WHEN** the openai provider has `exclude: ["gpt-image-1*"]`
- **THEN** `gpt-image-1.5` is registered neither as an image model nor as a chat model

### Requirement: Image generation goes through the proxy
Generating with a registered image model SHALL send exactly one request to the proxy endpoint with the configured proxy key, and SHALL NOT follow redirects:
- When the input holds only text, it SHALL post the joined text as the prompt to `/images/generations`.
- When the input holds at least one image block, it SHALL post the prompt and every image to `/images/edits`.

`aspectRatio` SHALL map to `1024x1024` for a square ratio, to `1536x1024` for a wider ratio and to `1024x1536` for a taller ratio. Without `aspectRatio`, or when it is not exactly two positive finite numbers separated by one colon, the size SHALL be `auto`. `size` values `1K`, `2K` and `4K` SHALL map to quality `low`, `medium` and `high`. Any other `size`, including names of built-in object properties, SHALL send no quality. Every returned image SHALL be an image block with the response's output format as MIME type, PNG by default.

#### Scenario: Text to image
- **WHEN** a script calls `generateImages` on `openai/gpt-image-2.6` with a text prompt and `{ aspectRatio: "1:1", size: "1K" }`
- **THEN** the proxy receives `/images/generations` with size `1024x1024` and quality `low`, and the result has `stopReason: "stop"` and at least one image block

#### Scenario: Malformed hints
- **WHEN** a script passes `{ aspectRatio: "1:1:0", size: "constructor" }`
- **THEN** the proxy receives size `auto` and no quality

#### Scenario: Edit with a reference image
- **WHEN** the input holds a text block and an image block
- **THEN** the proxy receives `/images/edits` carrying that image, and the result has `stopReason: "stop"` and an image block

### Requirement: Image errors are results, not exceptions
An HTTP error, a redirect, a response that is unreadable, not JSON or carries no usable image data, a network failure or an unreadable or malformed key SHALL produce a fulfilled result with `stopReason: "error"` and an `errorMessage`; generation SHALL NOT throw. An aborted request SHALL produce `stopReason: "aborted"`. The `errorMessage` SHALL be fixed text and SHALL NOT contain any part of the response body or of an exception message. Whenever a response was received, the message SHALL start with `HTTP <status>`. It SHALL contain no value taken from the response, not even an error type or code. For an HTTP error the adapter SHALL read at most 64 KB of the body and compare only `error.code`, then `error.type`, by exact string equality against a fixed allowlist: codes `moderation_blocked` and `content_policy_violation` → `rejected by the provider's safety system`, `rate_limit_exceeded` → `rate limited by the provider`, `insufficient_quota` → `provider quota exhausted`, `invalid_api_key` → `proxy rejected the API key`, `model_not_found` → `model not available on the proxy`, and, only when no code matched, type `image_generation_user_error` → `rejected as an invalid image request`. On a match the message SHALL be `HTTP <status>: <fixed text>`, made of our own text only. With no match, or when the body is longer than the cap, unreadable or not JSON, the message SHALL be exactly `HTTP <status>`; an abort during that read SHALL give `stopReason: "aborted"`. Other received responses SHALL give `HTTP <status>` plus a fixed category. A response with a malformed payload, such as `{"data":[null]}`, SHALL be treated as a response without image data.

#### Scenario: Proxy rejects the request
- **WHEN** the proxy answers 400 with a JSON error body whose `error.code` and `error.type` are not on the allowlist
- **THEN** the result is `stopReason: "error"` with `errorMessage` exactly `HTTP 400` and no image blocks

#### Scenario: Moderation rejection
- **WHEN** the proxy answers an `/images/edits` request with 400 and `{"error":{"message":"Your request was rejected by the safety system. ...","type":"image_generation_user_error","param":null,"code":"moderation_blocked"}}`
- **THEN** the result is `stopReason: "error"` with `errorMessage` exactly `HTTP 400: rejected by the provider's safety system`, no image blocks, and no text of the body

#### Scenario: Encoded key in the body
- **WHEN** an error body or an image-less 200 body holds the key JSON-escaped with `\u003c`/`\u0026`/`\u003e` or percent-encoded in lowercase
- **THEN** the `errorMessage` is `HTTP <status>` with at most a fixed category, and neither the key nor any other text of the body can be recovered from it

#### Scenario: Encoded key in error codes
- **WHEN** a 400 body carries the key hex- or base64url-encoded in `error.code` or `error.type`
- **THEN** the `errorMessage` is exactly `HTTP 400`

#### Scenario: Malformed payload
- **WHEN** the proxy answers 200 with `{"data":[null]}`
- **THEN** the result is `stopReason: "error"` with empty output and an `errorMessage` that starts with `HTTP 200`

#### Scenario: Malformed key
- **WHEN** the configured key holds a lone UTF-16 surrogate and the request or its answer fails
- **THEN** generation returns a result with `stopReason: "error"` instead of throwing

#### Scenario: Redirect
- **WHEN** the proxy answers 307 with a `Location` header
- **THEN** the result is `stopReason: "error"` with an `errorMessage` that starts with `HTTP 307`, and the redirect target receives no request

### Requirement: Image models stay out of chat-only surfaces
An image model SHALL NOT be a target of a local alias or of a `latest/*` alias, and SHALL NOT be added to any picker group. An alias whose resolved target is classified `image` SHALL be treated as unresolved.

#### Scenario: Alias pointing at an image model
- **WHEN** a local alias `my/paint` resolves to `gpt-image-2.6`
- **THEN** `my/paint` is not registered, and the existing unresolved-alias reporting covers it

#### Scenario: Kept or bound record for an image model
- **WHEN** a kept or bound retention record names `openai/gpt-image-2.5`, which the catalogue serves, and `gpt-image-2.5` has a hand-off mark or no mark at all
- **THEN** the record does not turn the model on and the hub row shows no `kept` cause, so the model is off unless a hand-on mark or `include` selects it; a chat model with the same record stays on as kept

### Requirement: The hub marks image models
The hub Models tab SHALL list image models in their provider like any other served model. Their rows SHALL be visibly marked as image models. Hand marks and rule previews SHALL work on them unchanged.

#### Scenario: Image row in Models
- **WHEN** the Models tab shows the openai provider with `gpt-image-2.6` served
- **THEN** its row carries the image marker, and Space toggles its hand mark like on a chat row
