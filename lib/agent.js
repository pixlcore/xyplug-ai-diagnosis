import { generateText, hasToolCall, stepCountIs } from "ai";
import { buildDiagnosticTools } from "./tools.js";
import { buildInitialPrompt, buildPreparedPrompt, SYSTEM_PROMPT } from "./prompt.js";

export async function runAgenticInvestigation(options) {
	let submitted = null;
	const toolkit = buildDiagnosticTools({
		service: options.service,
		maxToolCalls: options.config.maxToolCalls,
		onSubmit: (diagnosis) => { submitted = diagnosis; },
		trace: options.trace
	});

	const result = await generateText({
		model: options.model,
		system: composeSystem(options.config.systemPromptAddition),
		prompt: buildInitialPrompt({
			manifest: options.manifest,
			baseline: options.baseline,
			limits: options.limits,
			addition: options.config.systemPromptAddition
		}),
		tools: toolkit.tools,
		stopWhen: [stepCountIs(options.config.maxAgentSteps), hasToolCall("submit_diagnosis")],
		temperature: options.config.temperature,
		maxOutputTokens: options.config.maxOutputTokens,
		abortSignal: options.signal
	});

	return {
		diagnosis: submitted,
		text: result.text || "",
		steps: result.steps?.length || 0,
		toolCalls: toolkit.getToolCalls(),
		usage: result.totalUsage || result.usage,
		finishReason: result.finishReason || "unknown"
	};
}

export async function runPreparedInvestigation(options) {
	const result = await generateText({
		model: options.model,
		system: composeSystem(options.config.systemPromptAddition),
		prompt: buildPreparedPrompt({
			manifest: options.manifest,
			evidence: options.preparedEvidence,
			limits: options.limits,
			addition: options.config.systemPromptAddition
		}),
		temperature: options.config.temperature,
		maxOutputTokens: options.config.maxOutputTokens,
		abortSignal: options.signal
	});
	return {
		diagnosis: null,
		text: result.text || "",
		steps: 1,
		toolCalls: 0,
		usage: result.totalUsage || result.usage,
		finishReason: result.finishReason || "unknown"
	};
}

function composeSystem(addition) {
	return addition ? `${SYSTEM_PROMPT}\n\nOperator-provided context:\n${addition}` : SYSTEM_PROMPT;
}

export function isToolCompatibilityError(error) {
	return /(?:tool|function)[ -]?(?:call|calling|use)|does not support tools|unsupported.*tool/i.test(error?.message || "");
}
