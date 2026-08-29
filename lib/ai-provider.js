import { createAnthropic } from "@ai-sdk/anthropic";
import { createCohere } from "@ai-sdk/cohere";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createXai } from "@ai-sdk/xai";

const PROVIDERS = {
	anthropic: createAnthropic,
	cohere: createCohere,
	deepseek: createDeepSeek,
	google: createGoogleGenerativeAI,
	groq: createGroq,
	mistral: createMistral,
	openai: createOpenAI,
	local: createOpenAICompatible,
	xai: createXai
};

// Resolve provider/model configuration using the same conventions as xyplug-ai.
export function resolveAIProvider(params, env = process.env) {
	const rawModel = String(params.model || "").trim();
	const baseURL = String(params.base_url || "").trim();
	if (!rawModel) throw new Error("Required parameter 'model' was not provided.");

	let providerName;
	let modelName;
	if (baseURL) {
		providerName = "local";
		modelName = rawModel.toLowerCase().startsWith("local/") ? rawModel.slice(6) : rawModel;
	}
	else {
		const slash = rawModel.indexOf("/");
		if (slash < 1 || slash === rawModel.length - 1) {
			throw new Error("Parameter 'model' must use the form 'provider/model'.");
		}
		providerName = rawModel.slice(0, slash).toLowerCase();
		modelName = rawModel.slice(slash + 1);
	}

	if (providerName === "local" && !baseURL) {
		throw new Error("Parameter 'base_url' is required for provider 'local'.");
	}
	const factory = PROVIDERS[providerName];
	if (!factory) throw new Error(`Unsupported AI provider '${providerName}'. Supported providers: ${Object.keys(PROVIDERS).sort().join(", ")}.`);

	// Keep Secret Vault setup provider-neutral. The selected provider always
	// receives the single AI_API_KEY value, regardless of its native env name.
	const apiKey = env.AI_API_KEY || "";
	if (!apiKey && !baseURL) {
		throw new Error("Missing AI credential. Set AI_API_KEY.");
	}

	const options = {};
	if (apiKey) options.apiKey = apiKey;
	if (baseURL) options.baseURL = baseURL;
	const provider = providerName === "local" ? factory({ ...options, name: "local" }) : factory(options);

	return {
		model: provider(modelName),
		providerName,
		modelName,
		baseURL,
		apiKeyEnvironment: "AI_API_KEY"
	};
}

export const supportedProviders = Object.keys(PROVIDERS).sort();
