import { stringList } from "./util.js";

const SENSITIVE_ENV_NAME = /(?:api[_-]?key|secret|token|password|passwd|authorization|cookie|credential|private[_-]?key)/i;

// Build one redaction function that is applied before evidence reaches logs or AI.
export function createRedactor({ env = process.env, extraPatterns = "", extraValues = [] } = {}) {
	const values = new Set();

	// Only collect environment values whose names strongly indicate credentials.
	for (const [name, value] of Object.entries(env || {})) {
		if (SENSITIVE_ENV_NAME.test(name) && typeof value === "string" && value.length >= 4) values.add(value);
	}
	for (const value of extraValues) {
		if (typeof value === "string" && value.length >= 4) values.add(value);
	}

	// Invalid user patterns are ignored rather than breaking an investigation.
	const customPatterns = stringList(extraPatterns).flatMap((source) => {
		try {
			return [new RegExp(source, "gi")];
		}
		catch {
			return [];
		}
	});

	return function redact(input) {
		let text = String(input ?? "");

		// Replace exact known secret values first, longest first to handle overlap.
		for (const value of [...values].sort((a, b) => b.length - a.length)) {
			text = text.split(value).join("[REDACTED]");
		}

		// Remove common credential shapes even when their exact values are unknown.
		text = text
			.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
			.replace(/(-----BEGIN [^-]*PRIVATE KEY-----)[\s\S]*?(-----END [^-]*PRIVATE KEY-----)/gi, "$1\n[REDACTED]\n$2")
			.replace(/(["'](?:authorization|proxy-authorization|cookie|set-cookie)["']\s*[:=]\s*["'])[^"']*(["'])/gi, "$1[REDACTED]$2")
			.replace(/((?:authorization|proxy-authorization)\s*[:=]\s*)(?:Basic\s+|Bearer\s+)?[^\s"',}]+/gi, "$1[REDACTED]")
			.replace(/((?:cookie|set-cookie)\s*[:=]\s*)[^\r\n,}]+/gi, "$1[REDACTED]")
			.replace(/((?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\s*["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[REDACTED]");

		for (const pattern of customPatterns) {
			pattern.lastIndex = 0;
			text = text.replace(pattern, "[REDACTED]");
		}
		return text;
	};
}
