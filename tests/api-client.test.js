import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { XyOpsClient, XYOPS_API_NAMES } from "../lib/api-client.js";

test("API client exposes only the documented read-only endpoint allowlist", () => {
	assert.deepEqual(XYOPS_API_NAMES, [
		"get_job",
		"get_jobs",
		"get_job_log",
		"tail_live_job_log",
		"get_server",
		"get_latest_monitor_data",
		"get_historical_monitor_data",
		"search_snapshots",
		"search_alerts",
		"get_active_jobs",
		"search_jobs"
	]);
	const client = new XyOpsClient({ baseURL: "https://xyops.example.com", apiKey: "test-key" });
	assert.throws(() => client.endpoint("run_event"), /not allowlisted/);
});

test("API client authenticates with the X-API-Key header", async (context) => {
	let receivedKey = "";
	const server = http.createServer((request, response) => {
		receivedKey = request.headers["x-api-key"] || "";
		request.resume();
		request.on("end", () => {
			response.setHeader("Content-Type", "application/json");
			response.end(JSON.stringify({ code: 0, job: { id: "japi" } }));
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	context.after(() => server.close());

	const address = server.address();
	const client = new XyOpsClient({ baseURL: `http://127.0.0.1:${address.port}`, apiKey: "test-key" });
	const job = await client.getJob("japi");
	assert.equal(job.id, "japi");
	assert.equal(receivedKey, "test-key");
});

test("API client retries a completed job log while its upload is pending", async (context) => {
	let requests = 0;
	const server = http.createServer((request, response) => {
		requests++;
		if (requests < 3) {
			response.statusCode = 204;
			response.end();
			return;
		}
		response.statusCode = 200;
		response.setHeader("Content-Type", "text/plain");
		response.end("uploaded log");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	context.after(() => server.close());

	const address = server.address();
	const client = new XyOpsClient({
		baseURL: `http://127.0.0.1:${address.port}`,
		apiKey: "test-key",
		logRetryDelaysMs: [1, 1]
	});
	const result = await client.downloadJobLog("jretry");

	assert.equal(requests, 3);
	assert.equal(result.buffer.toString("utf8"), "uploaded log");
});
