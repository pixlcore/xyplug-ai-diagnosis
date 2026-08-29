import test from "node:test";
import assert from "node:assert/strict";
import { MockLanguageModelV3 } from "ai/test";
import { runAgenticInvestigation } from "../lib/agent.js";

test("agentic runner executes submit_diagnosis and stops the loop", async () => {
	const submitted = {
		summary: "A job failed.",
		root_cause: "Connection timeout.",
		confidence: 0.8,
		failed_jobs: ["jone"],
		affected_servers: ["sone"],
		evidence: [{ id: "job-log-1", finding: "The log reports a timeout." }],
		remediation: ["Check the service."],
		verification: ["Rerun the job."],
		unknowns: []
	};
	const model = new MockLanguageModelV3({
		doGenerate: {
			content: [{
				type: "tool-call",
				toolCallId: "call-1",
				toolName: "submit_diagnosis",
				input: JSON.stringify(submitted)
			}],
			finishReason: { unified: "tool-calls", raw: "tool_calls" },
			usage: {
				inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
				outputTokens: { total: 10, text: 10, reasoning: 0 }
			},
			warnings: []
		}
	});
	const result = await runAgenticInvestigation({
		model,
		service: {},
		manifest: { incident_job: "jone" },
		baseline: [],
		limits: {},
		config: {
			maxToolCalls: 5,
			maxAgentSteps: 5,
			temperature: 0.1,
			maxOutputTokens: 1024,
			systemPromptAddition: ""
		}
	});
	assert.deepEqual(result.diagnosis, submitted);
	assert.equal(result.toolCalls, 0);
	assert.equal(result.steps, 1);
});
