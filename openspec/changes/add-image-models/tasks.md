# Tasks

## 1. Classification

- [x] 1.1 Add `src/image-models.ts` with `classifyModel(id, bridgeType?, overrideType?)` implementing the source order and id rule from the `image-models` spec. Verify with a new `tests/image-classify.test.ts` covering the four classification scenarios, unknown values and case-insensitivity.
- [x] 1.2 Read an optional per-model `type` from catalogue entries in `src/fetch-models.ts` (built-in and custom pool) and accept `overrides[id].type` in `src/config.ts` without adding keys on save. Verify with a fetch-models parsing test, and verify that `tests/config-*.test.ts` still pass.

## 2. Image generation adapter

- [x] 2.1 Implement `generateImages` for API `pi-cliproxyapi-openai-images` in `src/image-models.ts`: generations versus edits routing, aspectRatio/size mapping, image blocks with MIME from `output_format`, usage, and error and abort results that never contain the key. Verify with `tests/image-adapter.test.ts` against a stubbed `options.fetch`, covering the text-to-image, edit and 400-error scenarios.

## 3. Registration

- [x] 3.1 In `src/apply.ts`, split the selected models of each built-in and custom provider by `classifyModel`. Emit image entries (`type: "image"`, model-level `api` and `baseUrl`, `output: ["image"]`, input defaulting to text and image), attach `images` to the provider config, and register a provider that selects only image models. Verify with `tests/apply-images.test.ts` (legacy list, include pattern, exclude scenarios), and verify that `tests/apply-backcompat.test.ts` stays green with an unchanged golden plus a new "listed image model" case.
- [x] 3.2 Keep image entries out of the `RegisteredProvider` map passed to `buildAliasProvider` and `reconcilePicker`. Verify with an alias test where `my/paint` → `gpt-image-2.6` is not registered and is reported unresolved.

## 4. Hub

- [x] 4.1 Render the image marker on image rows in the Models tab, with hand marks and rule preview unchanged. Verify with a `tests/hub-models-ui.test.ts` case asserting the marker and the Space toggle on an image row.

## 5. Docs and release prep

- [x] 5.1 README: document image models (classification, `overrides[id].type`, codemode usage snippet) and add "0.7.0 release notes" including the instruction to delete the `lproxy-images.ts` side extension. Bump `package.json` to 0.7.0. Verify that `tests/readme-keys.test.ts` passes.

## 6. Integration

- [x] 6.1 Run `npm run typecheck` and `npm test`, and run `npm run check:child` with a headless child that loads the worktree. In that child, `models.getAvailableOfType("image")` must list `openai/gpt-image-2.6` and one real `generateImages` call through the live proxy must return `stopReason: "stop"` with an image. Verify that `/model` (or `--list-models gpt-image`) shows no `gpt-image` chat entry.
