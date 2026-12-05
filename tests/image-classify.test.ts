// classifyModel: bridge type, then overrides[id].type, then the id rule.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { classifyModel } from "../src/image-models.ts";

await test("Codex image ids are image, chat ids are chat", () => {
	assert.equal(classifyModel("gpt-image-2.6"), "image");
	assert.equal(classifyModel("gpt-image-2.5-flare"), "image");
	assert.equal(classifyModel("gpt-6.2-sol"), "chat");
});

await test("Id rule: prefixes and a whole image segment, case-insensitive", () => {
	for (const id of ["dall-e-3", "imagen-4.0", "GPT-Image-1.5", "gemini-2.5-flash-image", "x-IMAGE-preview", "image-1"])
		assert.equal(classifyModel(id), "image", id);
	for (const id of ["gpt-6.2-sol", "imagery-1", "my-images", "claude-opus-5-5", "gpt-imagine"])
		assert.equal(classifyModel(id), "chat", id);
});

await test("Override wins over the id rule", () => {
	assert.equal(classifyModel("gemini-2.5-flash-image", undefined, "chat"), "chat");
});

await test("Override marks an unknown name", () => {
	assert.equal(classifyModel("vendor-painter-1", undefined, "image"), "image");
});

await test("Bridge type wins over override and id rule", () => {
	assert.equal(classifyModel("gpt-image-2.6", "chat"), "chat");
	assert.equal(classifyModel("gpt-image-2.6", "chat", "image"), "chat");
	assert.equal(classifyModel("gpt-6.2-sol", "image", "chat"), "image");
});

await test("Unknown values are ignored and the next source decides", () => {
	assert.equal(classifyModel("gpt-image-2.6", "embedding", "video"), "image");
	assert.equal(classifyModel("vendor-painter-1", "IMAGE", "image"), "image");
	assert.equal(classifyModel("gpt-image-2.6", 42, "chat"), "chat");
	assert.equal(classifyModel("gpt-6.2-sol", null, undefined), "chat");
});

done("image-classify.test.ts");
