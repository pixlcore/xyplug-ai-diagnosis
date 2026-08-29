import { validId } from "./util.js";
import { setTimeout as delay } from "node:timers/promises";

// A completed job record can become visible before its compressed log finishes
// uploading. Retry HTTP 204 responses for a short, bounded window.
const DEFAULT_LOG_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 5000];

// This is the complete xyOps API surface available to the Plugin. Keeping the
// allowlist next to the HTTP client prevents accidental generic API access.
export const XYOPS_API_NAMES = Object.freeze([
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

const XYOPS_API_ALLOWLIST = new Set(XYOPS_API_NAMES);

// Minimal authenticated client for the narrow, read-only xyOps API surface.
export class XyOpsClient {
	constructor({ baseURL, apiKey, signal, redact, trace, logRetryDelaysMs = DEFAULT_LOG_RETRY_DELAYS_MS }) {
		this.baseURL = String(baseURL || "").trim().replace(/\/+$/, "");
		this.apiKey = String(apiKey || "");
		this.signal = signal;
		this.redact = redact || ((value) => String(value));
		this.trace = trace || (() => {});
		this.logRetryDelaysMs = logRetryDelaysMs;
		this.cache = new Map();
	}

	endpoint(name) {
		if (!XYOPS_API_ALLOWLIST.has(name)) throw new Error(`xyOps API '${name}' is not allowlisted.`);
		return `${this.baseURL}/api/app/${name}/v1`;
	}

	async request(name, params = {}, { cache = true } = {}) {
		const cacheKey = `${name}:${JSON.stringify(params)}`;
		if (cache && this.cache.has(cacheKey)) return this.cache.get(cacheKey);

		const promise = this.requestUncached(name, params);
		if (cache) this.cache.set(cacheKey, promise);
		try {
			return await promise;
		}
		catch (error) {
			if (cache) this.cache.delete(cacheKey);
			throw error;
		}
	}

	async requestUncached(name, params) {
		this.trace(`xyOps API: ${name}`);
		const response = await fetch(this.endpoint(name), {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-API-Key": this.apiKey
			},
			body: JSON.stringify(params),
			signal: this.signal
		});

		const text = await response.text();
		let data;
		try {
			data = JSON.parse(text);
		}
		catch {
			throw new Error(`xyOps API ${name} returned HTTP ${response.status} with invalid JSON.`);
		}
		if (!response.ok || data.code) {
			throw new Error(this.redact(data.description || `xyOps API ${name} failed with HTTP ${response.status}.`));
		}
		return data;
	}

	async getJob(id) {
		const jobId = validId(id);
		if (!jobId) throw new Error("Invalid Job ID.");
		return (await this.request("get_job", { id: jobId })).job;
	}

	async getJobs(ids, verbose = false) {
		const cleanIds = ids.map(validId).filter(Boolean);
		if (!cleanIds.length) return [];
		return (await this.request("get_jobs", { ids: cleanIds, verbose })).jobs || [];
	}

	async getServer(id) {
		const serverId = validId(id);
		if (!serverId) throw new Error("Invalid Server ID.");
		return this.request("get_server", { id: serverId });
	}

	async getLatestMonitorData(server, sys = "hourly", limit = 24) {
		return this.request("get_latest_monitor_data", { server: validId(server), sys, limit });
	}

	async getHistoricalMonitorData(server, sys, date, limit) {
		return this.request("get_historical_monitor_data", { server: validId(server), sys, date, limit });
	}

	async searchAlerts(params) {
		return this.request("search_alerts", params);
	}

	async searchSnapshots(params) {
		return this.request("search_snapshots", params);
	}

	async searchJobs(params) {
		return this.request("search_jobs", params);
	}

	async getActiveJobs(params) {
		return this.request("get_active_jobs", params, { cache: false });
	}

	async tailLiveJobLog(id, bytes) {
		return this.request("tail_live_job_log", { id: validId(id), bytes }, { cache: false });
	}

	async downloadJobLog(id) {
		const jobId = validId(id);
		if (!jobId) throw new Error("Invalid Job ID.");
		const url = new URL(this.endpoint("get_job_log"));
		url.searchParams.set("id", jobId);

		this.trace(`xyOps API: get_job_log (${jobId})`);
		for (let attempt = 0; attempt <= this.logRetryDelaysMs.length; attempt++) {
			const response = await fetch(url, {
				method: "GET",
				headers: { "X-API-Key": this.apiKey },
				signal: this.signal
			});
			if (response.status !== 204) {
				if (!response.ok) throw new Error(`xyOps job log request failed with HTTP ${response.status}.`);
				return {
					buffer: Buffer.from(await response.arrayBuffer()),
					contentEncoding: response.headers.get("content-encoding") || ""
				};
			}

			if (attempt === this.logRetryDelaysMs.length) return null;
			const waitMs = this.logRetryDelaysMs[attempt];
			this.trace(`xyOps job log ${jobId} is not uploaded yet; retrying in ${waitMs} ms (${attempt + 1}/${this.logRetryDelaysMs.length})`);
			await delay(waitMs, undefined, this.signal ? { signal: this.signal } : undefined);
		}

		return null;
	}
}
