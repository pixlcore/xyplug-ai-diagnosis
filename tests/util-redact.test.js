import test from "node:test";
import assert from "node:assert/strict";
import { byteLength, bytesParam, confidenceValue, getBytesFromText, humanizeEpochTimestamps, resolveIncidentJobId, truncateUtf8 } from "../lib/util.js";
import { createRedactor } from "../lib/redact.js";
import { EvidenceBudget } from "../lib/evidence.js";

test("truncateUtf8 respects byte limits without corrupting characters", () => {
	const text = "frog 🐸 toad";
	const truncated = truncateUtf8(text, 9);
	assert.ok(byteLength(truncated) <= 9);
	assert.equal(Buffer.from(truncated).toString("utf8"), truncated);
});

test("confidenceValue preserves unknown confidence", () => {
	assert.equal(confidenceValue(null), null);
	assert.equal(confidenceValue(""), null);
	assert.equal(confidenceValue(1.5), 1);
	assert.equal(confidenceValue(-1), 0);
});

test("getBytesFromText parses human-readable and legacy byte amounts", () => {
	assert.equal(getBytesFromText("64K"), 65536);
	assert.equal(getBytesFromText("250K"), 256000);
	assert.equal(getBytesFromText("1.5 MB"), 1572864);
	assert.equal(getBytesFromText("65536"), 65536);
});

test("bytesParam applies defaults and safe bounds", () => {
	assert.equal(bytesParam("", "250K", 16384, 10485760), 256000);
	assert.equal(bytesParam("1K", "250K", 16384, 10485760), 16384);
	assert.equal(bytesParam("20M", "250K", 16384, 10485760), 10485760);
});

test("humanizeEpochTimestamps uses local time and omits today's date", () => {
	const now = new Date(2026, 7, 28, 20, 0, 0);
	const todayStart = new Date(2026, 7, 28, 16, 51, 38, 355).getTime() / 1000;
	const todayEnd = new Date(2026, 7, 28, 16, 51, 39, 422).getTime() / 1000;
	const older = new Date(2026, 7, 27, 9, 5, 4).getTime() / 1000;

	assert.equal(
		humanizeEpochTimestamps(`Ran at ${todayStart}\u2013${todayEnd}.`, now),
		"Ran at 4:51:38.355 PM\u20134:51:39.422 PM."
	);
	assert.equal(humanizeEpochTimestamps(`Previously at ${older}.`, now), "Previously at Aug 27, 2026 at 9:05:04 AM.");
	assert.equal(humanizeEpochTimestamps("Processed 4096 bytes.", now), "Processed 4096 bytes.");
});

test("resolveIncidentJobId prefers the manual job_id User Parameter", () => {
	assert.equal(resolveIncidentJobId({
		params: { job_id: "jmanual" },
		parent: { job: "jparent" }
	}), "jmanual");
	assert.equal(resolveIncidentJobId({
		params: { job_id: "" },
		parent: { job: "jparent" }
	}), "jparent");
	assert.equal(resolveIncidentJobId({ params: { job_id: "invalid-id" } }), "");
});

test("redactor removes exact secrets and common credential shapes", () => {
	const redact = createRedactor({
		env: { XYOPS_API_KEY: "super-secret-key", NORMAL_VALUE: "visible" },
		extraPatterns: "customer-[0-9]+"
	});
	const result = redact("key=super-secret-key Authorization: Bearer abc.def customer-123 NORMAL=visible");
	assert.doesNotMatch(result, /super-secret-key|abc\.def|customer-123/);
	assert.match(result, /NORMAL=visible/);
});

test("evidence budget accounts for redacted UTF-8 bytes", () => {
	const budget = new EvidenceBudget({ maxBytes: 8, redact: (value) => value.replace("secret", "x") });
	const item = budget.add("sample", "secret-frog");
	assert.equal(item.data, "x-frog");
	assert.equal(item.returned_bytes, 6);
	assert.equal(budget.usedBytes, 6);
	assert.equal(item.truncated, false);
});
