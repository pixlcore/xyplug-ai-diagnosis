import { jsonSchema, tool } from "ai";

// Expose a deliberately small, read-only tool surface to the model.
export function buildDiagnosticTools({ service, maxToolCalls, onSubmit, trace }) {
	let toolCalls = 0;
	const log = trace || (() => {});

	function bounded(name, definition, execute, options = {}) {
		return tool({
			...definition,
			execute: async (input) => {
				if (!options.terminal) {
					toolCalls++;
					log(`AI tool ${toolCalls}/${maxToolCalls}: ${name}`);
					if (toolCalls > maxToolCalls) {
						return { error: "Maximum tool-call limit reached. Submit the best diagnosis possible with current evidence." };
					}
				}
				else log(`AI terminal tool: ${name}`);
				try {
					return await execute(input || {});
				}
				catch (error) {
					return { error: error.message || "Tool execution failed." };
				}
			}
		});
	}

	const tools = {
		get_incident_tree: bounded("get_incident_tree", {
			description: "Return the compact incident tree, workflow relationships, final failures, retries, servers, and evidence gaps.",
			inputSchema: jsonSchema({ type: "object", properties: {}, additionalProperties: false })
		}, () => service.incidentTree()),

		get_job_details: bounded("get_job_details", {
			description: "Return selected detail groups for one allowlisted incident-related job. Request only groups needed for diagnosis.",
			inputSchema: jsonSchema({
				type: "object",
				properties: {
					job_id: { type: "string", description: "An allowlisted xyOps Job ID." },
					groups: {
						type: "array",
						items: { type: "string", enum: ["parameters", "input", "output", "activity", "performance", "files", "tags"] },
						maxItems: 7
					}
				},
				required: ["job_id"],
				additionalProperties: false
			})
		}, (input) => service.jobDetails(input)),

		read_job_log: bounded("read_job_log", {
			description: "Read a bounded tail, head/tail, search result, or small full log for one allowlisted incident-related job.",
			inputSchema: jsonSchema({
				type: "object",
				properties: {
					job_id: { type: "string" },
					mode: { type: "string", enum: ["tail", "head_tail", "search", "full"] },
					bytes: { type: "integer", minimum: 1, maximum: 1048576 },
					search: { type: "string", maxLength: 256 },
					context_lines: { type: "integer", minimum: 0, maximum: 20 }
				},
				required: ["job_id", "mode"],
				additionalProperties: false
			})
		}, (input) => service.readJobLog(input)),

		get_server_health: bounded("get_server_health", {
			description: "Return identity, online state, current health, and bounded monitoring samples for an affected server.",
			inputSchema: jsonSchema({
				type: "object",
				properties: {
					server_id: { type: "string" },
					timeline: { type: "string", enum: ["hourly", "daily", "monthly", "yearly"] },
					samples: { type: "integer", minimum: 1, maximum: 24 },
					start: { type: "number", description: "Optional Unix timestamp for historical data near the incident." },
					end: { type: "number", description: "Optional Unix timestamp describing the requested window end." }
				},
				required: ["server_id"],
				additionalProperties: false
			})
		}, (input) => service.serverHealth(input)),

		search_snapshots: bounded("search_snapshots", {
			description: "Search full historical xyOps server snapshots near the incident. Use this when current health is too new or minute monitor history lacks the required point-in-time detail.",
			inputSchema: jsonSchema({
				type: "object",
				properties: {
					server_id: { type: "string", description: "An allowlisted affected Server ID." },
					job_id: { type: "string", description: "An allowlisted incident Job ID captured by a snapshot." },
					source: { type: "string", enum: ["alert", "watch", "user", "job"] },
					start: { type: "number", description: "Optional Unix timestamp for the beginning of the snapshot window." },
					end: { type: "number", description: "Optional Unix timestamp for the end of the snapshot window." },
					limit: { type: "integer", minimum: 1, maximum: 10 }
				},
				additionalProperties: false
			})
		}, (input) => service.searchSnapshots(input)),

		find_related_alerts: bounded("find_related_alerts", {
			description: "Find bounded xyOps alert invocations related to an allowlisted job, server, or incident time window.",
			inputSchema: jsonSchema({
				type: "object",
				properties: {
					job_id: { type: "string" },
					server_id: { type: "string" },
					start: { type: "number" },
					end: { type: "number" },
					limit: { type: "integer", minimum: 1, maximum: 20 }
				},
				additionalProperties: false
			})
		}, (input) => service.relatedAlerts(input)),

		find_related_jobs: bounded("find_related_jobs", {
			description: "Find bounded active or recent jobs related to an allowlisted source job. Returned trusted IDs become inspectable.",
			inputSchema: jsonSchema({
				type: "object",
				properties: {
					mode: { type: "string", enum: ["active_same_server", "active_same_event", "recent_failures_same_event", "recent_same_plugin"] },
					job_id: { type: "string" },
					limit: { type: "integer", minimum: 1, maximum: 20 }
				},
				required: ["mode"],
				additionalProperties: false
			})
		}, (input) => service.relatedJobs(input)),

		submit_diagnosis: bounded("submit_diagnosis", {
			description: "Submit the final evidence-based diagnosis. Call this when enough evidence has been gathered.",
			inputSchema: jsonSchema({
				type: "object",
				properties: {
					summary: { type: "string" },
					root_cause: { type: "string" },
					confidence: { type: "number", minimum: 0, maximum: 1 },
					failed_jobs: { type: "array", items: { type: "string" } },
					affected_servers: { type: "array", items: { type: "string" } },
					evidence: {
						type: "array",
						items: {
							type: "object",
							properties: { id: { type: "string" }, finding: { type: "string" } },
							required: ["id", "finding"],
							additionalProperties: false
						}
					},
					remediation: { type: "array", items: { type: "string" } },
					verification: { type: "array", items: { type: "string" } },
					unknowns: { type: "array", items: { type: "string" } },
					evidence_limitations: { type: "array", items: { type: "string" } },
					related_signals: { type: "array", items: { type: "string" } }
				},
				required: ["summary", "root_cause", "confidence", "failed_jobs", "affected_servers", "evidence", "remediation", "verification", "unknowns"],
				additionalProperties: false
			})
		}, async (input) => {
			onSubmit(input);
			return { accepted: true, message: "Diagnosis recorded. End the investigation." };
		}, { terminal: true })
	};

	return { tools, getToolCalls: () => Math.min(toolCalls, maxToolCalls) };
}
