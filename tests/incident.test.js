import test from "node:test";
import assert from "node:assert/strict";
import { IncidentBuilder } from "../lib/incident.js";

test("incident builder discovers nested workflows and excludes retried attempts", async () => {
	const records = {
		jroot: {
			id: "jroot",
			type: "workflow",
			code: "warning",
			workflow: {
				nodes: [{ id: "nfirst", title: "Extract", type: "event" }, { id: "nnested", title: "Nested", type: "event" }],
				jobs: {
					nfirst: [
						{ id: "jold", code: 1, retried: true, server: "sone" },
						{ id: "jfinal", code: 2, server: "sone" }
					],
					nnested: [{ id: "jnested", code: "warning", server: "stwo" }]
				}
			}
		},
		jold: { id: "jold", code: 1, retried: true, server: "sone", state: "complete" },
		jfinal: { id: "jfinal", code: 2, server: "sone", state: "complete", output: "failure" },
		jnested: {
			id: "jnested",
			type: "workflow",
			code: "warning",
			server: "stwo",
			workflow: { jobs: { ndeep: [{ id: "jdeep", code: 3, server: "sthree" }] } }
		},
		jdeep: { id: "jdeep", code: 3, server: "sthree", state: "complete" }
	};
	const api = {
		async getJob(id) { return records[id]; },
		async getJobs(ids) { return ids.map((id) => records[id] || { err: "missing" }); },
		async getServer(id) {
			return { server: { id, title: `Server ${id}`, hostname: `${id}.example.test` } };
		}
	};
	const builder = new IncidentBuilder({ api, maxDepth: 5 });
	const manifest = await builder.build("jroot");

	assert.deepEqual(new Set(manifest.failed_jobs), new Set(["jfinal", "jdeep"]));
	assert.ok(!manifest.failed_jobs.includes("jold"));
	assert.deepEqual(new Set(manifest.affected_servers), new Set(["sone", "stwo", "sthree"]));
	assert.equal(manifest.servers.find((server) => server.id === "sone").title, "Server sone");
	assert.equal(manifest.relations.length, 4);
	assert.equal(manifest.workflow_depth_limited, false);
});

test("incident builder follows ordinary job retry chains", async () => {
	const records = {
		jfirst: { id: "jfirst", code: 1, retried: true, jobs: [{ id: "jsecond", reason: "retry" }] },
		jsecond: { id: "jsecond", code: 7, retry_prev: "jfirst" }
	};
	const api = {
		async getJob(id) { return records[id]; },
		async getJobs() { return []; }
	};
	const manifest = await new IncidentBuilder({ api }).build("jfirst");
	assert.deepEqual(manifest.failed_jobs, ["jsecond"]);
	assert.equal(manifest.relations[0].reason, "retry_next");
});
