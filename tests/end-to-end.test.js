import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("CLI skips self-diagnosis before validating configuration or secrets", async () => {
	const input = {
		xy: 1,
		type: "event",
		id: "jdiagnosisretry",
		event: "eaidiagnosis",
		parent: {
			job: "jdiagnosisfailed",
			event: "eaidiagnosis",
			code: "config",
			description: "AI_API_KEY is missing"
		}
	};
	const child = spawn(process.execPath, ["index.js"], {
		cwd: projectDirectory,
		// Deliberately provide no environment configuration. The recursion guard
		// must complete before JOB_BASE_URL or Secret Vault values are checked.
		env: {},
		stdio: ["pipe", "pipe", "pipe"]
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => { stdout += chunk; });
	child.stderr.on("data", (chunk) => { stderr += chunk; });
	child.stdin.end(JSON.stringify(input));
	const [exitCode] = await once(child, "close");

	assert.equal(exitCode, 0, stderr);
	const messages = stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
	assert.equal(messages.length, 1);
	assert.equal(messages[0].xy, 1);
	assert.equal(messages[0].code, 0);
	assert.match(messages[0].description, /Skipped recursive AI diagnosis/);
	assert.equal(stderr, "");
});

test("CLI completes a Prepared Context diagnosis over XYWP", async (context) => {
	const report = `# Incident Summary
The sample job failed.

## Most Likely Root Cause
The database connection timed out.

## Confidence
90%

## Supporting Evidence
- job-log-1: The job log reports a database timeout.

## Recommended Remediation
- Check database connectivity.

## Verification Steps
- Rerun the sample job.`;
	const server = http.createServer(async (request, response) => {
		const body = await readBody(request);
		response.setHeader("Content-Type", "application/json");

		if (request.url === "/api/app/get_job/v1") {
			assert.equal(request.headers["x-api-key"], "xyops-test-key");
			assert.equal(JSON.parse(body).id, "jfailed");
			response.end(JSON.stringify({
				code: 0,
				job: {
					id: "jfailed",
					event: "etest",
					plugin: "ptest",
					state: "complete",
					code: 1,
					description: "Database timeout",
					started: 1000,
					completed: 1010,
					output: "Error: database connection timed out"
				}
			}));
			return;
		}
		if (request.url === "/api/app/search_alerts/v1") {
			response.end(JSON.stringify({ code: 0, rows: [], list: { length: 0 } }));
			return;
		}
		if (request.url === "/v1/chat/completions") {
			response.end(JSON.stringify({
				id: "chatcmpl-test",
				object: "chat.completion",
				created: 1,
				model: "mock-model",
				choices: [{ index: 0, message: { role: "assistant", content: report }, finish_reason: "stop" }],
				usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
			}));
			return;
		}

		response.statusCode = 404;
		response.end(JSON.stringify({ code: "notfound", description: request.url }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	context.after(() => server.close());

	const address = server.address();
	const baseURL = `http://127.0.0.1:${address.port}`;
	const input = {
		xy: 1,
		type: "event",
		id: "jdiagnosis",
		parent: { job: "jignored", code: 1, description: "Database timeout" },
		params: {
			job_id: "jfailed",
			investigation_mode: "prepared",
			model: "mock-model",
			base_url: `${baseURL}/v1`,
			include_related_alerts: true
		}
	};
	const child = spawn(process.execPath, ["index.js"], {
		cwd: projectDirectory,
		env: { ...process.env, JOB_BASE_URL: baseURL, XYOPS_API_KEY: "xyops-test-key" },
		stdio: ["pipe", "pipe", "pipe"]
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => { stdout += chunk; });
	child.stderr.on("data", (chunk) => { stderr += chunk; });
	child.stdin.end(JSON.stringify(input));
	const [exitCode] = await once(child, "close");

	assert.equal(exitCode, 0, stderr);
	const messages = stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
	const final = messages.at(-1);
	assert.equal(final.xy, 1);
	assert.equal(final.code, 0);
	assert.equal(final.label, "Diagnosis");
	assert.equal(final.icon, "stethoscope");
	assert.equal(final.data.diagnosis.incident_job, "jfailed");
	assert.equal(final.data.diagnosis.root_cause, "The database connection timed out.");
	assert.equal(final.data.diagnosis.confidence, 0.9);
	assert.match(final.markdown.content, /Check database connectivity/);
});

function readBody(request) {
	return new Promise((resolve) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
	});
}
