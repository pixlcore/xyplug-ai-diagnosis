import test from "node:test";
import assert from "node:assert/strict";
import { resolveAIProvider } from "../lib/ai-provider.js";

test("all cloud providers require the single AI_API_KEY variable", () => {
	assert.throws(() => resolveAIProvider(
		{ model: "openai/test-model" },
		{}
	), /Set AI_API_KEY/);

	const resolved = resolveAIProvider(
		{ model: "openai/test-model" },
		{ AI_API_KEY: "shared-provider-key" }
	);
	assert.equal(resolved.providerName, "openai");
	assert.equal(resolved.modelName, "test-model");
	assert.equal(resolved.apiKeyEnvironment, "AI_API_KEY");
});

test("a local endpoint may omit AI_API_KEY", () => {
	const resolved = resolveAIProvider({
		model: "qwen3:30b",
		base_url: "http://localhost:11434/v1"
	}, {});
	assert.equal(resolved.providerName, "local");
	assert.equal(resolved.apiKeyEnvironment, "AI_API_KEY");
});
