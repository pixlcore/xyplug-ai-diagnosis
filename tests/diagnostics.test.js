import test from "node:test";
import assert from "node:assert/strict";
import { DiagnosticService } from "../lib/diagnostics.js";
import { EvidenceBudget } from "../lib/evidence.js";

test("snapshot search is incident-scoped and returns historical server data", async () => {
	let requestParams;
	const service = new DiagnosticService({
		api: {
			async searchSnapshots(params) {
				requestParams = params;
				return {
					rows: [{
						id: "snapone",
						type: "server",
						source: "alert",
						date: 1010,
						server: "sone",
						hostname: "worker-one",
						data: { load: [4, 3, 2], processes: { all: 42 } }
					}],
					list: { length: 1 }
				};
			}
		},
		incident: {
			rootId: "jroot",
			allowsServer: (id) => id === "sone",
			allowsJob: (id) => id === "jroot",
			getJob: () => ({ started: 1000, completed: 1020 })
		},
		evidence: new EvidenceBudget({ maxBytes: 65536 }),
		config: { lookbackSeconds: 600, maxLogResultBytes: 32768 }
	});

	const result = await service.searchSnapshots({
		server_id: "sone",
		job_id: "jroot",
		source: "alert",
		start: 900,
		end: 1100,
		limit: 3
	});

	assert.equal(requestParams.query, "type:server server:sone jobs:jroot source:alert date:>=900 date:<=1100");
	assert.equal(requestParams.verbose, false);
	assert.equal(requestParams.limit, 3);
	assert.equal(result.source, "server-snapshots");
	assert.equal(result.data.rows[0].data.processes.all, 42);
	await assert.rejects(() => service.searchSnapshots({ server_id: "sother" }), /allowlist/);
});
