import { createReadStream } from "node:fs";
import { open, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { gunzip as gunzipCallback } from "node:zlib";
import { promisify } from "node:util";
import { byteLength, truncateUtf8, validId } from "./util.js";

const gunzip = promisify(gunzipCallback);

// Acquire each log at most once, then serve all slices from the local cache.
export class JobLogCache {
	constructor({ api, incident, maxLogs = 5, maxResultBytes = 65536, directory = process.cwd(), trace }) {
		this.api = api;
		this.incident = incident;
		this.maxLogs = maxLogs;
		this.maxResultBytes = maxResultBytes;
		this.directory = directory;
		this.trace = trace || (() => {});
		this.cache = new Map();
		this.inflight = new Map();
	}

	async acquire(id) {
		const jobId = validId(id);
		if (!this.incident.allowsJob(jobId)) throw new Error("Job ID is outside this incident's evidence allowlist.");
		if (this.cache.has(jobId)) return this.cache.get(jobId);
		if (this.inflight.has(jobId)) return this.inflight.get(jobId);
		if (this.cache.size + this.inflight.size >= this.maxLogs) throw new Error("Maximum distinct log limit reached.");

		const promise = this.acquireUncached(jobId);
		this.inflight.set(jobId, promise);
		try {
			const entry = await promise;
			this.cache.set(jobId, entry);
			return entry;
		}
		finally {
			this.inflight.delete(jobId);
		}
	}

	async acquireUncached(jobId) {
		const job = await this.incident.loadAllowedJob(jobId);
		if (typeof job.output === "string" && job.output.length) {
			this.trace(`Log source ${jobId}: inline output (${byteLength(job.output)} bytes)`);
			return { jobId, text: job.output, origin: "inline", fetched: false };
		}

		if (job.state && job.state !== "complete") {
			const response = await this.api.tailLiveJobLog(jobId, Math.min(this.maxResultBytes, 1048576));
			return { jobId, text: response.text || "", origin: "live_tail", fetched: true };
		}

		const downloaded = await this.api.downloadJobLog(jobId);
		if (!downloaded) return { jobId, text: "", origin: "missing", fetched: true };

		const sourcePath = path.join(this.directory, `.xyplug-ai-diagnosis-${jobId}.source`);
		const textPath = path.join(this.directory, `.xyplug-ai-diagnosis-${jobId}.log`);
		await writeFile(sourcePath, downloaded.buffer);

		// Node fetch may decode Content-Encoding automatically, so trust the bytes.
		const isGzip = downloaded.buffer.length >= 2 && downloaded.buffer[0] === 0x1f && downloaded.buffer[1] === 0x8b;
		const textBuffer = isGzip ? await gunzip(downloaded.buffer) : downloaded.buffer;
		await writeFile(textPath, textBuffer);
		this.trace(`Log source ${jobId}: downloaded once (${downloaded.buffer.length} bytes, ${textBuffer.length} decoded bytes)`);
		return {
			jobId,
			origin: "download",
			fetched: true,
			sourcePath,
			textPath,
			compressedBytes: downloaded.buffer.length,
			decodedBytes: textBuffer.length,
			wasGzip: isGzip
		};
	}

	async read(id, options = {}) {
		const wasCached = this.cache.has(validId(id));
		const entry = await this.acquire(id);
		const text = entry.text || "";
		const sourceBytes = entry.decodedBytes ?? byteLength(text);
		const mode = options.mode || "tail";
		const limit = Math.max(1, Math.min(Number(options.bytes) || this.maxResultBytes, this.maxResultBytes));
		const selectionOptions = {
			mode,
			limit,
			search: String(options.search || ""),
			contextLines: Number(options.context_lines) || 2,
			sourceBytes
		};
		const selected = entry.textPath
			? await selectFromFile(entry.textPath, selectionOptions)
			: selectFromText(text, selectionOptions);

		const returnedBytes = byteLength(selected);
		return {
			job_id: entry.jobId,
			mode,
			origin: entry.origin,
			text: selected,
			source_bytes: sourceBytes,
			returned_bytes: returnedBytes,
			omitted_bytes: Math.max(0, sourceBytes - returnedBytes),
			truncated: returnedBytes < sourceBytes,
			downloaded: entry.fetched,
			cache_reused: wasCached
		};
	}
}

function selectFromText(text, options) {
	if (options.mode === "full") {
		if (options.sourceBytes > options.limit) throw new Error("The full log exceeds the per-result limit. Use tail, head_tail, or search.");
		return text;
	}
	if (options.mode === "head_tail") {
		const half = Math.floor(options.limit / 2);
		return truncateUtf8(`${truncateUtf8(text, half)}\n\n[... middle omitted ...]\n\n${tailUtf8(text, options.limit - half)}`, options.limit);
	}
	if (options.mode === "search") return searchLines(text, options.search, options.contextLines, options.limit);
	return tailUtf8(text, options.limit);
}

async function selectFromFile(filename, options) {
	if (options.mode === "full") {
		if (options.sourceBytes > options.limit) throw new Error("The full log exceeds the per-result limit. Use tail, head_tail, or search.");
		return readFile(filename, "utf8");
	}
	if (options.mode === "search") return searchFile(filename, options.search, options.contextLines, options.limit);
	if (options.mode === "head_tail") {
		const half = Math.floor(options.limit / 2);
		const [head, tail] = await Promise.all([
			readFilePart(filename, 0, Math.min(options.sourceBytes, half + 4)),
			readFilePart(filename, Math.max(0, options.sourceBytes - half - 4), Math.min(options.sourceBytes, half + 4))
		]);
		return truncateUtf8(`${truncateUtf8(head, half)}\n\n[... middle omitted ...]\n\n${tailUtf8(tail, options.limit - half)}`, options.limit);
	}

	const tail = await readFilePart(filename, Math.max(0, options.sourceBytes - options.limit - 4), Math.min(options.sourceBytes, options.limit + 4));
	return tailUtf8(tail, options.limit);
}

async function readFilePart(filename, position, length) {
	const handle = await open(filename, "r");
	try {
		const buffer = Buffer.alloc(Math.max(0, length));
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
		return buffer.subarray(0, bytesRead).toString("utf8");
	}
	finally {
		await handle.close();
	}
}

async function searchFile(filename, search, contextLines, maxBytes) {
	if (!search) throw new Error("Search mode requires non-empty search text.");
	const input = createReadStream(filename, { encoding: "utf8" });
	const reader = readline.createInterface({ input, crlfDelay: Infinity });
	const needle = search.toLowerCase();
	const previous = [];
	const selected = [];
	const selectedNumbers = new Set();
	let lineNumber = 0;
	let following = 0;

	const add = (number, line) => {
		if (selectedNumbers.has(number)) return;
		selectedNumbers.add(number);
		selected.push(`${number}: ${line}`);
	};

	for await (const line of reader) {
		lineNumber++;
		const matches = line.toLowerCase().includes(needle);
		if (matches) {
			for (const prior of previous) add(prior.number, prior.line);
			add(lineNumber, line);
			following = contextLines;
		}
		else if (following > 0) {
			add(lineNumber, line);
			following--;
		}

		previous.push({ number: lineNumber, line });
		if (previous.length > contextLines) previous.shift();
		if (byteLength(selected.join("\n")) >= maxBytes) break;
	}
	reader.close();
	input.destroy();
	return truncateUtf8(selected.join("\n") || "No matching log lines were found.", maxBytes);
}

function tailUtf8(text, maxBytes) {
	if (byteLength(text) <= maxBytes) return text;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (byteLength(text.slice(middle)) <= maxBytes) high = middle;
		else low = middle + 1;
	}
	return text.slice(low);
}

function searchLines(text, search, contextLines, maxBytes) {
	if (!search) throw new Error("Search mode requires non-empty search text.");
	const lines = text.split(/\r?\n/);
	const needle = search.toLowerCase();
	const selected = new Set();
	for (let index = 0; index < lines.length; index++) {
		if (!lines[index].toLowerCase().includes(needle)) continue;
		for (let offset = -contextLines; offset <= contextLines; offset++) {
			if (index + offset >= 0 && index + offset < lines.length) selected.add(index + offset);
		}
	}
	const output = [...selected].sort((a, b) => a - b).map((index) => `${index + 1}: ${lines[index]}`).join("\n");
	return truncateUtf8(output || "No matching log lines were found.", maxBytes);
}
