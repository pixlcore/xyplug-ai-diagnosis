import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { JobLogCache } from "../lib/log-cache.js";

test("log cache downloads and decompresses a log only once", async () => {
	const directory = await mkdtemp(path.join(tmpdir(), "xyplug-ai-diagnosis-"));
	const sourceText = "start\nconnection timeout\nend\n";
	let downloads = 0;
	const job = { id: "jlogtest", state: "complete", log_file_size: sourceText.length };
	const incident = {
		allowsJob: (id) => id === job.id,
		loadAllowedJob: async () => job
	};
	const api = {
		async downloadJobLog() {
			downloads++;
			return { buffer: gzipSync(sourceText), contentEncoding: "gzip" };
		}
	};
	const cache = new JobLogCache({ api, incident, directory, maxLogs: 2, maxResultBytes: 1024 });

	const first = await cache.read(job.id, { mode: "tail", bytes: 1024 });
	const second = await cache.read(job.id, { mode: "search", search: "timeout", bytes: 1024 });
	assert.equal(downloads, 1);
	assert.equal(first.text, sourceText);
	assert.match(second.text, /connection timeout/);
	assert.equal(first.cache_reused, false);
	assert.equal(second.cache_reused, true);
	assert.equal(await readFile(path.join(directory, `.xyplug-ai-diagnosis-${job.id}.log`), "utf8"), sourceText);
});

test("full mode refuses a source larger than the result limit", async () => {
	const job = { id: "jinline", state: "complete", output: "x".repeat(100) };
	const incident = { allowsJob: () => true, loadAllowedJob: async () => job };
	const cache = new JobLogCache({ api: {}, incident, maxResultBytes: 20 });
	await assert.rejects(() => cache.read(job.id, { mode: "full", bytes: 20 }), /exceeds/);
});
