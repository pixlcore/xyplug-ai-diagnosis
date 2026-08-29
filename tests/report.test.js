import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDiagnosis, parseMarkdownDiagnosis, renderReport } from "../lib/report.js";

const markdown = `# Incident Summary
The extraction failed.

## Most Likely Root Cause
The database connection timed out.

## Confidence
85%

## Supporting Evidence
- log-jone-1: The log contains a connection timeout.

## Recommended Remediation
- Check database pool saturation.

## Verification Steps
1. Rerun the extraction.

## Unknowns and Evidence Limitations
- Database metrics were unavailable.`;

test("prepared Markdown is parsed into stable diagnosis fields", () => {
	const parsed = parseMarkdownDiagnosis(markdown);
	assert.equal(parsed.root_cause, "The database connection timed out.");
	assert.equal(parsed.confidence, 0.85);
	assert.equal(parsed.evidence[0].id, "log-jone-1");

	const normalized = normalizeDiagnosis({
		diagnosis: null,
		text: markdown,
		manifest: {
			incident_job: "jone",
			jobs: [{ id: "jone" }],
			failed_jobs: ["jone"],
			affected_servers: ["sone"],
			gaps: []
		},
		investigation: { mode: "prepared", provider: "local", model: "test", steps: 1, tool_calls: 0, evidence_bytes: 100, elapsed_ms: 5, stop_reason: "stop" }
	});
	assert.equal(normalized.summary, "The extraction failed.");
	assert.equal(normalized.root_cause, "The database connection timed out.");
	assert.match(renderReport(normalized), /Check database pool saturation/);
});

test("renderReport emits compact Markdown lists", () => {
	const report = renderReport({
		summary: "A test incident.",
		root_cause: "A test failure.",
		confidence: 0.9,
		evidence: [
			{ id: "log-1", finding: "First finding." },
			{ id: "job-2", finding: "Second finding." }
		],
		failed_jobs: ["jone", "jtwo"],
		affected_servers: ["sone", "stwo", "sthree"],
		remediation: ["First action.", "Second action."],
		verification: [],
		related_signals: [],
		unknowns: [],
		evidence_limitations: [],
		investigation: {
			mode: "agentic",
			provider: "openai",
			model: "test",
			steps: 1,
			tool_calls: 2,
			evidence_bytes: 100,
			elapsed_ms: 5,
			stop_reason: "stop"
		}
	}, "", [
		{ id: "sone", title: "Primary Worker", hostname: "worker-one.example.test" },
		{ id: "stwo", hostname: "worker-two.example.test" }
	]);

	assert.match(report, /- \*\*log-1:\*\* First finding\.\n- \*\*job-2:\*\* Second finding\./);
	assert.match(report, /- Failed jobs: #jone, #jtwo\n- Servers: #sone \(Primary Worker\), #stwo \(worker-two\.example\.test\), #sthree/);
	assert.match(report, /- First action\.\n- Second action\./);
	assert.doesNotMatch(report, /^- .+\n\n^- /m);
});

test("renderReport replaces raw Unix timestamps with readable local dates", () => {
	const historicalDate = new Date(2021, 0, 2, 3, 4, 5, 250);
	const epoch = historicalDate.getTime() / 1000;
	const report = renderReport({
		summary: `The job failed at ${epoch}.`,
		root_cause: "A test failure.",
		confidence: 1,
		evidence: [],
		failed_jobs: [],
		affected_servers: [],
		remediation: [],
		verification: [],
		related_signals: [],
		unknowns: [],
		evidence_limitations: [],
		investigation: {
			mode: "agentic",
			provider: "openai",
			model: "test",
			steps: 1,
			tool_calls: 0,
			evidence_bytes: 10,
			elapsed_ms: 1,
			stop_reason: "stop"
		}
	});

	assert.doesNotMatch(report, new RegExp(String(epoch).replace(".", "\\.")));
	assert.match(report, /Jan 2, 2021 at 3:04:05\.250 AM/);
});
