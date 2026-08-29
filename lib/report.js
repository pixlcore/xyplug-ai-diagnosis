import { confidenceValue, humanizeEpochTimestamps, validId } from "./util.js";

// Normalize provider output into stable data fields for downstream workflows.
export function normalizeDiagnosis({ diagnosis, text, manifest, investigation }) {
	const allowedJobs = new Set((manifest.jobs || []).map((job) => job.id));
	const allowedServers = new Set(manifest.affected_servers || []);
	const source = diagnosis && typeof diagnosis === "object" ? diagnosis : parseMarkdownDiagnosis(text);
	const fallbackSummary = firstUsefulLine(text) || `Investigation completed for job #${manifest.incident_job}.`;
	const evidenceLimitations = list(source.evidence_limitations);

	if (investigation.truncated && !evidenceLimitations.includes("The configured evidence budget was reached.")) {
		evidenceLimitations.push("The configured evidence budget was reached.");
	}
	if (manifest.workflow_depth_limited) evidenceLimitations.push("Nested workflow discovery reached the configured depth limit.");
	for (const gap of manifest.gaps || []) evidenceLimitations.push(`Job #${gap.job_id}: ${gap.reason}`);

	return {
		incident_job: manifest.incident_job,
		summary: String(source.summary || fallbackSummary).trim(),
		root_cause: String(source.root_cause || "The model returned an unstructured analysis. Review the report and evidence limitations below.").trim(),
		confidence: confidenceValue(source.confidence),
		failed_jobs: filteredIds(source.failed_jobs?.length ? source.failed_jobs : manifest.failed_jobs, allowedJobs),
		affected_servers: filteredIds(source.affected_servers?.length ? source.affected_servers : manifest.affected_servers, allowedServers),
		evidence: Array.isArray(source.evidence) ? source.evidence.slice(0, 50).map((item) => ({
			id: String(item?.id || "").slice(0, 128),
			finding: String(item?.finding || "").slice(0, 2000)
		})).filter((item) => item.id && item.finding) : [],
		remediation: list(source.remediation),
		verification: list(source.verification),
		related_signals: list(source.related_signals),
		unknowns: list(source.unknowns),
		evidence_limitations: [...new Set(evidenceLimitations)],
		investigation
	};
}

// Prepared Context and non-compliant agent models may return Markdown instead of a tool call.
// Extract the standard report sections so downstream fields remain useful and stable.
export function parseMarkdownDiagnosis(text) {
	const sections = new Map();
	let current = "";
	for (const line of String(text || "").split(/\r?\n/)) {
		const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
		if (heading) {
			current = heading[1].trim().toLowerCase();
			sections.set(current, []);
		}
		else if (current) sections.get(current).push(line);
	}

	const find = (...names) => {
		for (const [name, lines] of sections) {
			if (names.some((wanted) => name.includes(wanted))) return lines.join("\n").trim();
		}
		return "";
	};
	const confidenceText = find("confidence");
	const confidenceMatch = confidenceText.match(/(\d+(?:\.\d+)?)\s*%/);
	const decimalMatch = confidenceText.match(/\b(0(?:\.\d+)?|1(?:\.0+)?)\b/);
	const confidence = confidenceMatch ? Number(confidenceMatch[1]) / 100 : (decimalMatch ? Number(decimalMatch[1]) : null);

	return {
		summary: find("incident summary", "summary"),
		root_cause: find("root cause", "likely cause"),
		confidence,
		evidence: bulletEvidence(find("supporting evidence", "evidence")),
		remediation: bullets(find("recommended remediation", "remediation")),
		verification: bullets(find("verification")),
		related_signals: bullets(find("related signals")),
		unknowns: bullets(find("unknowns")),
		evidence_limitations: bullets(find("evidence limitations", "limitations"))
	};
}

export function renderReport(diagnosis, modelText = "", servers = []) {
	const serverIndex = new Map(servers.map((server) => [server.id, server]));
	const sections = [
		"# Incident Summary",
		diagnosis.summary,
		"## Most Likely Root Cause",
		diagnosis.root_cause,
		"## Confidence",
		diagnosis.confidence === null ? "Not provided" : `${Math.round(diagnosis.confidence * 100)}%`
	];

	if (diagnosis.evidence.length) {
		sections.push(
			"## Supporting Evidence",
			diagnosis.evidence.map((item) => `- **${item.id}:** ${item.finding}`).join("\n")
		);
	}
	if (diagnosis.failed_jobs.length || diagnosis.affected_servers.length) {
		const affected = [];
		sections.push("## Affected Jobs and Servers");
		if (diagnosis.failed_jobs.length) affected.push(`- Failed jobs: ${diagnosis.failed_jobs.map((id) => `#${id}`).join(", ")}`);
		if (diagnosis.affected_servers.length) affected.push(`- Servers: ${diagnosis.affected_servers.map((id) => serverReference(id, serverIndex)).join(", ")}`);
		sections.push(affected.join("\n"));
	}
	appendList(sections, "Recommended Remediation", diagnosis.remediation);
	appendList(sections, "Verification Steps", diagnosis.verification);
	appendList(sections, "Related Signals", diagnosis.related_signals);
	appendList(sections, "Unknowns", diagnosis.unknowns);
	appendList(sections, "Evidence Limitations", diagnosis.evidence_limitations);

	// Preserve useful unstructured model analysis without treating it as normalized fact.
	if (!diagnosis.evidence.length && modelText.trim()) {
		sections.push("## Model Analysis", modelText.trim());
	}

	sections.push(
		"## Investigation Metadata",
		[
			`- Mode: ${diagnosis.investigation.mode}`,
			`- Provider/model: ${diagnosis.investigation.provider}/${diagnosis.investigation.model}`,
			`- Model steps: ${diagnosis.investigation.steps}`,
			`- Tool calls: ${diagnosis.investigation.tool_calls}`,
			`- Evidence returned: ${diagnosis.investigation.evidence_bytes} bytes`,
			`- Elapsed time: ${diagnosis.investigation.elapsed_ms} ms`,
			`- Stop reason: ${diagnosis.investigation.stop_reason}`
		].join("\n")
	);
	// Keep raw epochs available to the investigation itself, but convert any the
	// model repeats in its prose into server-local display times for readers.
	return humanizeEpochTimestamps(sections.join("\n\n"));
}

function appendList(sections, title, values) {
	if (values.length) sections.push(`## ${title}`, values.map((value) => `- ${value}`).join("\n"));
}

// Add the most useful friendly server name while keeping the stable xyOps ID.
// Titles take precedence, with hostname used when the title is empty or is the ID.
function serverReference(id, serverIndex) {
	const server = serverIndex.get(id) || {};
	const name = [server.title, server.hostname]
		.map((value) => String(value || "").trim())
		.find((value) => value && value !== id);
	return name ? `#${id} (${escapeMarkdownInline(name)})` : `#${id}`;
}

function escapeMarkdownInline(value) {
	return String(value).replace(/([\\`*_{}[\]()])/g, "\\$1");
}

function list(value) {
	return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean).slice(0, 50) : [];
}

function filteredIds(values, allowlist) {
	return [...new Set(list(values).map(validId).filter((id) => id && allowlist.has(id)))];
}

function firstUsefulLine(text) {
	return String(text || "").split(/\r?\n/).map((line) => line.replace(/^#+\s*/, "").trim()).find(Boolean) || "";
}

function bullets(text) {
	const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const items = lines.filter((line) => /^[-*]\s+|^\d+[.)]\s+/.test(line)).map((line) => line.replace(/^[-*]\s+|^\d+[.)]\s+/, "").trim());
	return items.length ? items : (text.trim() ? [text.trim()] : []);
}

function bulletEvidence(text) {
	return bullets(text).map((finding, index) => {
		const match = finding.match(/^\*{0,2}([a-z0-9_-]+)\*{0,2}\s*:\s*(.+)$/i);
		return match ? { id: match[1], finding: match[2] } : { id: `model-evidence-${index + 1}`, finding };
	});
}
