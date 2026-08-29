import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Marketplace metadata matches the NPM package", async () => {
	const packageData = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
	const portable = JSON.parse(await readFile(new URL("../xyops.json", import.meta.url)));
	assert.equal(portable.type, "xypdf");
	assert.match(portable.xyops, /^\d+\.\d+\.\d+$/);
	assert.equal(portable.items.length, 1);

	const plugin = portable.items[0].data;
	assert.equal(plugin.type, "event");
	assert.equal(plugin.command, `npx -y ${packageData.name}@${packageData.version}`);
	assert.equal(plugin.kill, "all", "Aborts must terminate the npx wrapper and the Plugin process tree.");
	const ids = plugin.params.map((param) => param.id);
	assert.equal(new Set(ids).size, ids.length, "Plugin parameter IDs must be unique.");
	assert.equal(ids.includes("timeout_ms"), false, "xyOps owns the event-level Max Run Time.");
	const model = plugin.params.find((param) => param.id === "model");
	assert.equal(model.type, "text");
	assert.equal(model.value, "openai/gpt-5.6-luna");
	assert.ok(plugin.params.some((param) => param.id === "base_url" && param.type === "text"));

	for (const [id, value] of [["max_evidence_size", "250K"], ["max_log_result", "64K"]]) {
		const param = plugin.params.find((item) => item.id === id);
		assert.equal(param.type, "text");
		assert.equal(param.variant, "text");
		assert.equal(param.value, value);
		assert.equal("range" in param, false);
	}
});
