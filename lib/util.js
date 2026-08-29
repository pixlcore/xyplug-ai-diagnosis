// Shared, dependency-free helpers for parameter parsing and bounded text handling.

// Convert a user-supplied value to a finite number and clamp it to safe bounds.
export function numberParam(value, fallback, min = -Infinity, max = Infinity) {
	if (value === undefined || value === null || value === "") return fallback;
	const number = Number(value);
	if (!Number.isFinite(number)) return fallback;
	return Math.min(Math.max(number, min), max);
}

// Parse a human-readable byte amount such as "64K" or "1.5 MB".  This is
// adapted from pixl-tools' getBytesFromText helper.  Plain integers continue
// to represent raw bytes for backward compatibility with older configurations.
export function getBytesFromText(text, unit = 1024) {
	text = String(text ?? "").trim();
	if (/^\d+$/.test(text)) return parseInt(text, 10);

	const multipliers = {
		b: 1,
		k: unit,
		m: unit * unit,
		g: unit * unit * unit,
		t: unit * unit * unit * unit
	};
	let bytes = 0;

	text.replace(/([\d.]+)\s*(\w)\w*\s*/g, (match, amount, suffix) => {
		const multiplier = multipliers[suffix.toLowerCase()] || 0;
		bytes += parseFloat(amount) * multiplier;
		return "";
	});

	return Math.floor(bytes);
}

// Parse a byte-size Plugin parameter and clamp it to the caller's safe range.
// Missing values use the human-readable default supplied by the Plugin.
export function bytesParam(value, fallback, min = 0, max = Infinity) {
	const source = (value === undefined || value === null || value === "") ? fallback : value;
	const bytes = getBytesFromText(source);
	return Math.min(Math.max(bytes, min), max);
}

// Convert Unix timestamps embedded in model prose to friendly server-local
// times.  The model still receives raw epochs so it can make exact historical
// API queries, but readers should never have to decode them in the report.
export function humanizeEpochTimestamps(value, now = new Date()) {
	return String(value ?? "").replace(/(?<![\d.])(\d{13}|\d{10}(?:\.\d+)?)(?!\d)/g, (match) => {
		const number = Number(match);
		const milliseconds = number >= 1000000000000 ? number : number * 1000;
		const date = new Date(milliseconds);

		// Restrict conversion to plausible modern operational timestamps.  This
		// avoids turning unrelated long numeric values into accidental dates.
		if (!Number.isFinite(milliseconds) || Number.isNaN(date.getTime())) return match;
		if (date.getFullYear() < 2000 || date.getFullYear() > 2100) return match;

		const sameDay = date.getFullYear() === now.getFullYear()
			&& date.getMonth() === now.getMonth()
			&& date.getDate() === now.getDate();
		const hour = date.getHours();
		const minute = String(date.getMinutes()).padStart(2, "0");
		const second = String(date.getSeconds()).padStart(2, "0");
		const fraction = date.getMilliseconds() ? `.${String(date.getMilliseconds()).padStart(3, "0")}` : "";
		const meridiem = hour >= 12 ? "PM" : "AM";
		const time = `${hour % 12 || 12}:${minute}:${second}${fraction} ${meridiem}`;
		if (sameDay) return time;

		const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
		return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} at ${time}`;
	});
}

// Parse a value from either xyOps JSON parameters or environment variables.
export function boolParam(value, fallback = false) {
	if (value === undefined || value === null || value === "") return fallback;
	if (typeof value === "boolean") return value;
	return /^(?:1|true|yes|on)$/i.test(String(value).trim());
}

// Job and server IDs are used in API queries and local cache filenames.
export function validId(value) {
	const id = String(value || "").trim();
	return /^[a-z0-9_]+$/.test(id) ? id : "";
}

// Prefer an explicit User Parameter for on-demand diagnoses, then fall back to
// the parent Job ID automatically supplied by an xyOps Run Event action.
export function resolveIncidentJobId(job) {
	const manualJobId = String(job?.params?.job_id || "").trim();
	return manualJobId ? validId(manualJobId) : validId(job?.parent?.job);
}

// Return the number of UTF-8 bytes, which is what evidence limits account for.
export function byteLength(value) {
	return Buffer.byteLength(String(value || ""), "utf8");
}

// Truncate text without splitting a multi-byte character.
export function truncateUtf8(value, maxBytes) {
	const text = String(value || "");
	if (maxBytes <= 0) return "";
	if (byteLength(text) <= maxBytes) return text;

	let low = 0;
	let high = text.length;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (byteLength(text.slice(0, middle)) <= maxBytes) low = middle;
		else high = middle - 1;
	}
	return text.slice(0, low);
}

// Convert any value into a compact list of non-empty strings.
export function stringList(value) {
	if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
	if (value === undefined || value === null || value === "") return [];
	return String(value).split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean);
}

// Remove undefined values so manifests stay compact and model-friendly.
export function compactObject(object) {
	return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

// Keep a number within the conventional confidence range.
export function confidenceValue(value) {
	if (value === undefined || value === null || value === "") return null;
	const number = Number(value);
	return Number.isFinite(number) ? Math.min(Math.max(number, 0), 1) : null;
}
