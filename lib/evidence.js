import { byteLength, truncateUtf8 } from "./util.js";

// Tracks every byte returned to the model and attaches provenance metadata.
export class EvidenceBudget {
	constructor({ maxBytes, redact }) {
		this.maxBytes = Math.max(0, maxBytes);
		this.usedBytes = 0;
		this.redact = redact || ((value) => String(value));
		this.sequence = 0;
		this.items = [];
		this.limitReached = false;
	}

	get remainingBytes() {
		return Math.max(0, this.maxBytes - this.usedBytes);
	}

	// Wrap evidence in a stable envelope, redacting and truncating as necessary.
	add(source, data, options = {}) {
		const evidenceId = `${source}-${++this.sequence}`;
		const raw = typeof data === "string" ? data : JSON.stringify(data);
		const redacted = this.redact(raw);
		const sourceBytes = options.sourceBytes ?? byteLength(redacted);
		const requestedLimit = Math.max(0, options.maxBytes ?? sourceBytes);
		const allowedBytes = Math.min(requestedLimit, this.remainingBytes);
		const returnedText = truncateUtf8(redacted, allowedBytes);
		const returnedBytes = byteLength(returnedText);
		const truncated = returnedBytes < sourceBytes;

		this.usedBytes += returnedBytes;
		if (truncated || this.remainingBytes === 0) this.limitReached = true;

		let returnedData = returnedText;
		if (typeof data !== "string" && !truncated) {
			try {
				returnedData = JSON.parse(returnedText);
			}
			catch {
				returnedData = returnedText;
			}
		}

		const envelope = {
			evidence_id: evidenceId,
			source,
			fetched_at: Date.now() / 1000,
			truncated,
			source_bytes: sourceBytes,
			returned_bytes: returnedBytes,
			remaining_evidence_bytes: this.remainingBytes,
			data: returnedData,
			...(options.meta || {})
		};
		this.items.push(envelope);
		return envelope;
	}
}
