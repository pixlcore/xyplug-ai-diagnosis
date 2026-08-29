#!/usr/bin/env node

// AI Diagnosis Event Plugin for xyOps
// Copyright (c) 2026 PixlCore LLC
// MIT License

import { performance } from "node:perf_hooks";
import { resolveAIProvider } from "./lib/ai-provider.js";
import { runAgenticInvestigation, runPreparedInvestigation, isToolCompatibilityError } from "./lib/agent.js";
import { XyOpsClient } from "./lib/api-client.js";
import { DiagnosticService } from "./lib/diagnostics.js";
import { EvidenceBudget } from "./lib/evidence.js";
import { IncidentBuilder } from "./lib/incident.js";
import { JobLogCache } from "./lib/log-cache.js";
import { createRedactor } from "./lib/redact.js";
import { normalizeDiagnosis, renderReport } from "./lib/report.js";
import { boolParam, bytesParam, numberParam, resolveIncidentJobId } from "./lib/util.js";

globalThis.AI_SDK_LOG_WARNINGS = false;

let finalSent = false;
let redactFinal = (value) => String(value);

// Main execution flow. Every successful and failed path ends in one final XYWP line.
async function main() {
	const started = performance.now();
	const job = await readJob();

	// A universal or category-level On Any Error action can fire when this
	// diagnosis event itself fails. Detect that self-reference using only the
	// XYWP input and exit successfully before configuration, secrets, APIs, or
	// the AI provider can produce another error and start a recursive loop.
	const currentEventId = String(job.event || "").trim();
	const parentEventId = String(job.parent?.event || "").trim();
	if (currentEventId && parentEventId && currentEventId === parentEventId) {
		sendFinal({
			code: 0,
			description: "Skipped recursive AI diagnosis because the failed parent job belongs to this AI Diagnosis event."
		});
		return;
	}

	const params = job.params || {};
	const config = parseConfig(params);
	const incidentJobId = resolveIncidentJobId(job);
	if (!incidentJobId) {
		throw new PluginError("config", "A valid incident Job ID is required. Enter it in the job_id User Parameter for an on-demand run, or launch this event from a Run Event action.");
	}

	const baseURL = String(process.env.JOB_BASE_URL || job.base_url || "").trim();
	if (!/^https?:\/\//i.test(baseURL)) throw new PluginError("env", "JOB_BASE_URL is missing or invalid.");
	if (!process.env.XYOPS_API_KEY) throw new PluginError("env", "Missing XYOPS_API_KEY. Assign a read-only xyOps API Key Secret Vault to this Plugin.");

	// Redaction is initialized before provider and API work so even errors are safe.
	const redact = createRedactor({
		env: process.env,
		extraPatterns: params.redaction_patterns
	});
	redactFinal = redact;
	config.systemPromptAddition = redact(config.systemPromptAddition);
	const trace = (message) => process.stderr.write(`[AI Diagnosis] ${redact(message)}\n`);
	const ai = resolveAIProvider(params);

	// xyOps owns the overall Max Run Time.  This signal only lets an operator or
	// the xyOps runner stop in-flight API and AI requests cleanly.
	const controller = new AbortController();
	const abortForSignal = () => controller.abort(new Error("AI diagnosis was terminated."));
	process.once("SIGTERM", abortForSignal);
	process.once("SIGINT", abortForSignal);

	try {
		sendUpdate({ progress: 0.05, status: "Loading incident data..." });
		trace(`Starting ${config.mode} investigation with ${ai.providerName}/${ai.modelName}`);

		const api = new XyOpsClient({
			baseURL,
			apiKey: process.env.XYOPS_API_KEY,
			signal: controller.signal,
			redact,
			trace
		});
		const incident = new IncidentBuilder({ api, maxDepth: config.workflowDepth, trace });
		const manifest = await incident.build(incidentJobId);
		trace(`Incident tree: ${manifest.jobs.length} jobs, ${manifest.failed_jobs.length} failures, ${manifest.affected_servers.length} servers`);

		const evidence = new EvidenceBudget({ maxBytes: config.maxEvidenceBytes, redact });
		// The initial manifest is evidence too, so redact and charge it to the global budget.
		const modelManifest = evidence.add("incident-manifest", manifest, {
			maxBytes: Math.min(config.maxEvidenceBytes, 65536)
		});
		const logs = new JobLogCache({
			api,
			incident,
			maxLogs: config.maxLogs,
			maxResultBytes: config.maxLogResultBytes,
			trace
		});
		const service = new DiagnosticService({ api, incident, logs, evidence, config, trace });

		sendUpdate({ progress: 0.2, status: "Collecting baseline evidence..." });
		const baseline = await collectBaseline(service, manifest, config, trace);
		const limits = limitSummary(config, evidence);

		let mode = config.mode;
		let result;
		if (mode === "prepared") {
			const preparedEvidence = await collectPreparedEvidence(service, manifest, baseline, config, trace);
			sendUpdate({ progress: 0.55, status: "Generating diagnosis from prepared evidence..." });
			result = await runPreparedInvestigation({
				model: ai.model,
				manifest: modelManifest,
				preparedEvidence,
				limits: limitSummary(config, evidence),
				config,
				signal: controller.signal
			});
		}
		else {
			sendUpdate({ progress: 0.4, status: "Running agentic investigation..." });
			try {
				result = await runAgenticInvestigation({
					model: ai.model,
					service,
					manifest: modelManifest,
					baseline,
					limits,
					config,
					signal: controller.signal,
					trace
				});
			}
			catch (error) {
				if (!config.fallbackToPrepared || !isToolCompatibilityError(error)) throw error;
				mode = "prepared-fallback";
				trace(`Agentic tools were unavailable. Falling back to Prepared Context: ${error.message}`);
				const preparedEvidence = await collectPreparedEvidence(service, manifest, baseline, config, trace);
				result = await runPreparedInvestigation({
					model: ai.model,
					manifest: modelManifest,
					preparedEvidence,
					limits: limitSummary(config, evidence),
					config,
					signal: controller.signal
				});
			}
		}

		sendUpdate({ progress: 0.9, status: "Building incident report..." });
		const elapsedMs = Math.round(performance.now() - started);
		const investigation = {
			mode,
			provider: ai.providerName,
			model: ai.modelName,
			steps: result.steps,
			tool_calls: result.toolCalls,
			evidence_bytes: evidence.usedBytes,
			truncated: evidence.limitReached,
			elapsed_ms: elapsedMs,
			stop_reason: result.finishReason,
			token_usage: result.usage || undefined
		};
		const safeModelText = redact(result.text || "");
		let safeSubmittedDiagnosis = null;
		if (result.diagnosis) {
			try {
				safeSubmittedDiagnosis = JSON.parse(redact(JSON.stringify(result.diagnosis)));
			}
			catch {
				trace("Structured diagnosis could not be preserved after custom redaction. Using model text fallback.");
			}
		}
		const diagnosis = normalizeDiagnosis({
			diagnosis: safeSubmittedDiagnosis,
			text: safeModelText,
			manifest,
			investigation
		});
		const markdown = renderReport(diagnosis, safeModelText, manifest.servers);

		trace(`Investigation complete in ${elapsedMs} ms; stop reason: ${result.finishReason}`);
		sendFinal({
			code: 0,
			label: "Diagnosis",
			icon: "stethoscope",
			markdown: {
				title: "AI Diagnosis",
				content: markdown,
				caption: "Evidence-based analysis generated by the configured AI provider."
			},
			data: {
				text: markdown,
				diagnosis
			},
			perf: { total: elapsedMs / 1000 }
		});
	}
	finally {
		process.removeListener("SIGTERM", abortForSignal);
		process.removeListener("SIGINT", abortForSignal);
	}
}

async function collectBaseline(service, manifest, config, trace) {
	const baseline = [];
	const candidates = [...new Set([...(manifest.failed_jobs || []), ...(manifest.warning_jobs || [])])];
	if (!candidates.length && manifest.incident_job) candidates.push(manifest.incident_job);
	const baselineBytes = Math.min(config.maxLogResultBytes, 16384);

	for (const jobId of candidates.slice(0, config.maxLogs)) {
		if (!service.evidence.remainingBytes) break;
		try {
			baseline.push(await service.readJobLog({ job_id: jobId, mode: "tail", bytes: baselineBytes }));
		}
		catch (error) {
			trace(`Baseline log unavailable for ${jobId}: ${error.message}`);
			baseline.push(service.addEvidence("log-gap", { job_id: jobId, error: error.message }, 2048, { job_id: jobId }));
		}
	}
	return baseline;
}

async function collectPreparedEvidence(service, manifest, baseline, config, trace) {
	const prepared = [...baseline];
	const root = service.incident.getJob(manifest.incident_job) || {};
	for (const serverId of (manifest.affected_servers || []).slice(0, 5)) {
		if (!service.evidence.remainingBytes) break;
		try {
			prepared.push(await service.serverHealth({
				server_id: serverId,
				timeline: "hourly",
				samples: 12,
				start: Math.max(0, (root.started || Date.now() / 1000) - config.lookbackSeconds),
				end: (root.completed || Date.now() / 1000) + 300
			}));
		}
		catch (error) {
			trace(`Server evidence unavailable for ${serverId}: ${error.message}`);
		}
	}

	if (config.includeRelatedAlerts && service.evidence.remainingBytes) {
		try {
			prepared.push(await service.relatedAlerts({
				job_id: manifest.incident_job,
				start: Math.max(0, (root.started || Date.now() / 1000) - config.lookbackSeconds),
				end: (root.completed || Date.now() / 1000) + 300,
				limit: 20
			}));
		}
		catch (error) {
			trace(`Related alert evidence unavailable: ${error.message}`);
		}
	}
	return prepared;
}

function parseConfig(params) {
	return {
		mode: String(params.investigation_mode || "agentic") === "prepared" ? "prepared" : "agentic",
		systemPromptAddition: String(params.system_prompt_addition || "").trim(),
		maxAgentSteps: Math.floor(numberParam(params.max_agent_steps, 10, 1, 30)),
		maxToolCalls: Math.floor(numberParam(params.max_tool_calls, 20, 1, 100)),
		maxEvidenceBytes: bytesParam(params.max_evidence_size, "250K", 16384, 10485760),
		maxLogResultBytes: bytesParam(params.max_log_result, "64K", 1024, 1048576),
		maxLogs: Math.floor(numberParam(params.max_logs, 5, 1, 25)),
		workflowDepth: Math.floor(numberParam(params.workflow_depth, 5, 0, 20)),
		lookbackSeconds: Math.floor(numberParam(params.historical_lookback, 3600, 300, 604800)),
		includeActiveJobs: boolParam(params.include_active_jobs, true),
		includeRelatedAlerts: boolParam(params.include_related_alerts, true),
		fallbackToPrepared: boolParam(params.fallback_to_prepared, true),
		temperature: numberParam(params.temperature, 0.1, 0, 2),
		maxOutputTokens: Math.floor(numberParam(params.max_output_tokens, 4096, 128, 32768))
	};
}

function limitSummary(config, evidence) {
	return {
		max_agent_steps: config.maxAgentSteps,
		max_tool_calls: config.maxToolCalls,
		max_evidence_bytes: config.maxEvidenceBytes,
		remaining_evidence_bytes: evidence.remainingBytes,
		max_log_result_bytes: config.maxLogResultBytes,
		max_distinct_logs: config.maxLogs,
		workflow_depth: config.workflowDepth
	};
}

async function readJob() {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	const raw = chunks.join("").trim();
	if (!raw) throw new PluginError("input", "No JSON input received on STDIN.");
	try {
		return JSON.parse(raw);
	}
	catch (error) {
		throw new PluginError("input", `Failed to parse JSON input: ${error.message}`);
	}
}

function sendUpdate(payload) {
	if (!finalSent) process.stdout.write(`${JSON.stringify({ xy: 1, ...payload })}\n`);
}

function sendFinal(payload) {
	if (finalSent) return;
	finalSent = true;
	process.stdout.write(`${JSON.stringify({ xy: 1, ...payload })}\n`);
}

class PluginError extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

main().catch((error) => {
	const message = error?.name === "AbortError" ? "AI diagnosis was terminated." : (error?.message || "Unknown error");
	sendFinal({ code: error?.code || "error", description: redactFinal(message) });
});
