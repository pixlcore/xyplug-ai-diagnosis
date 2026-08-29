import { summarizeJob, selectJobDetails } from "./incident.js";
import { validId } from "./util.js";

// Curated diagnostic operations shared by agentic and prepared-context modes.
export class DiagnosticService {
	constructor({ api, incident, logs, evidence, config, trace }) {
		this.api = api;
		this.incident = incident;
		this.logs = logs;
		this.evidence = evidence;
		this.config = config;
		this.trace = trace || (() => {});
	}

	incidentTree() {
		return this.addEvidence("incident-tree", this.incident.manifest, this.config.maxLogResultBytes);
	}

	async jobDetails({ job_id, groups = [] }) {
		const job = await this.incident.loadAllowedJob(job_id);
		return this.addEvidence("job-details", selectJobDetails(job, groups), this.config.maxLogResultBytes, { job_id: job.id });
	}

	async readJobLog(input) {
		const result = await this.logs.read(input.job_id, {
			mode: input.mode,
			bytes: input.bytes,
			search: input.search,
			context_lines: input.context_lines
		});
		return this.addEvidence("job-log", result, Math.min(this.config.maxLogResultBytes, input.bytes || this.config.maxLogResultBytes), {
			job_id: result.job_id,
			log_truncated: result.truncated,
			log_origin: result.origin
		});
	}

	async serverHealth({ server_id, timeline = "hourly", samples = 12, start, end }) {
		const serverId = validId(server_id);
		if (!this.incident.allowsServer(serverId)) throw new Error("Server ID is outside this incident's evidence allowlist.");
		const count = Math.max(1, Math.min(Number(samples) || 12, 24));
		const server = await this.api.getServer(serverId);
		let monitor = {};
		let monitorError = "";
		try {
			monitor = Number.isFinite(Number(start))
				? await this.api.getHistoricalMonitorData(serverId, timeline, Math.max(0, Math.floor(Number(start))), count)
				: await this.api.getLatestMonitorData(serverId, timeline, count);
		}
		catch (error) {
			// Server identity is still useful when monitoring history is unavailable.
			monitorError = error.message;
		}
		const data = {
			server: {
				id: server.server?.id,
				title: server.server?.title,
				hostname: server.server?.hostname,
				ip: server.server?.ip,
				groups: server.server?.groups,
				enabled: server.server?.enabled,
				online: server.online,
				platform: server.server?.info?.platform,
				release: server.server?.info?.release
			},
			current: pruneMonitor(monitor.data?.data || monitor.data || server.data?.data || server.data),
			timeline: (monitor.rows || []).slice(-count).map(pruneMonitor),
			monitoring_gap: monitorError || undefined,
			requested_window: Number.isFinite(Number(start)) ? { start: Number(start), end: Number(end) || undefined } : undefined
		};
		return this.addEvidence("server-health", data, this.config.maxLogResultBytes, { server_id: serverId });
	}

	async searchSnapshots({ server_id, job_id, source, start, end, limit = 5 } = {}) {
		const clauses = ["type:server"];
		let serverId = "";
		let jobId = "";

		// Snapshot searches must remain tied to the incident allowlist. This keeps
		// the AI from turning a historical lookup into an unrestricted DB search.
		if (server_id) {
			serverId = validId(server_id);
			if (!this.incident.allowsServer(serverId)) throw new Error("Server ID is outside this incident's evidence allowlist.");
			clauses.push(`server:${serverId}`);
		}
		if (job_id) {
			jobId = validId(job_id);
			if (!this.incident.allowsJob(jobId)) throw new Error("Job ID is outside this incident's evidence allowlist.");
			clauses.push(`jobs:${jobId}`);
		}
		if (!serverId && !jobId) throw new Error("A server_id or job_id is required for a snapshot search.");

		const allowedSources = new Set(["alert", "watch", "user", "job"]);
		const snapshotSource = String(source || "").trim().toLowerCase();
		if (snapshotSource && !allowedSources.has(snapshotSource)) throw new Error("Unsupported snapshot source.");
		if (snapshotSource) clauses.push(`source:${snapshotSource}`);

		// Default to the configured incident lookback window. The model may narrow
		// this window, but it cannot omit all incident scoping and search globally.
		const root = this.incident.getJob(this.incident.rootId) || {};
		const defaultStart = Math.max(0, Math.floor((root.started || Date.now() / 1000) - this.config.lookbackSeconds));
		const defaultEnd = Math.floor((root.completed || root.started || Date.now() / 1000) + 300);
		const windowStart = Number.isFinite(Number(start)) ? Math.max(0, Math.floor(Number(start))) : defaultStart;
		const windowEnd = Number.isFinite(Number(end)) ? Math.max(0, Math.floor(Number(end))) : defaultEnd;
		if (windowEnd < windowStart) throw new Error("Snapshot search end time must not precede the start time.");
		clauses.push(`date:>=${windowStart}`, `date:<=${windowEnd}`);

		const rowLimit = Math.max(1, Math.min(Number(limit) || 5, 10));
		const response = await this.api.searchSnapshots({
			query: clauses.join(" "),
			offset: 0,
			limit: rowLimit,
			sort_by: "_id",
			sort_dir: -1,
			verbose: false
		});
		const rows = (response.rows || []).slice(0, rowLimit).map(pruneSnapshot);
		return this.addEvidence("server-snapshots", {
			rows,
			total_matches: response.list?.length ?? rows.length,
			requested_window: { start: windowStart, end: windowEnd }
		}, this.config.maxLogResultBytes, { server_id: serverId || undefined, job_id: jobId || undefined });
	}

	async relatedAlerts({ job_id, server_id, start, end, limit = 20 } = {}) {
		if (!this.config.includeRelatedAlerts) throw new Error("Related-alert investigation is disabled by configuration.");
		const clauses = [];
		if (job_id) {
			const jobId = validId(job_id);
			if (!this.incident.allowsJob(jobId)) throw new Error("Job ID is outside this incident's evidence allowlist.");
			clauses.push(`jobs:${jobId}`);
		}
		if (server_id) {
			const serverId = validId(server_id);
			if (!this.incident.allowsServer(serverId)) throw new Error("Server ID is outside this incident's evidence allowlist.");
			clauses.push(`server:${serverId}`);
		}
		if (Number.isFinite(Number(start))) clauses.push(`start:>=${Math.floor(Number(start))}`);
		if (Number.isFinite(Number(end))) clauses.push(`start:<=${Math.floor(Number(end))}`);
		if (!clauses.length) clauses.push("active:true");

		const response = await this.api.searchAlerts({
			query: clauses.join(" "),
			offset: 0,
			limit: Math.max(1, Math.min(Number(limit) || 20, 20)),
			sort_by: "_id",
			sort_dir: -1
		});
		const rows = (response.rows || []).map((alert) => ({
			id: alert.id,
			alert: alert.alert,
			active: alert.active,
			server: alert.server,
			jobs: alert.jobs,
			message: alert.message,
			date: alert.date || alert.start,
			modified: alert.modified,
			count: alert.count
		}));
		return this.addEvidence("related-alerts", rows, this.config.maxLogResultBytes);
	}

	async relatedJobs({ mode, job_id, limit = 20 } = {}) {
		if (!this.config.includeActiveJobs && String(mode).startsWith("active_")) {
			throw new Error("Active-job correlation is disabled by configuration.");
		}
		const sourceId = validId(job_id || this.incident.rootId);
		if (!this.incident.allowsJob(sourceId)) throw new Error("Job ID is outside this incident's evidence allowlist.");
		const source = await this.incident.loadAllowedJob(sourceId);
		const rowLimit = Math.max(1, Math.min(Number(limit) || 20, 20));
		let response;

		switch (mode) {
			case "active_same_server":
				if (!validId(source.server)) throw new Error("The selected job has no server.");
				response = await this.api.getActiveJobs({ server: source.server, limit: rowLimit });
				break;
			case "active_same_event":
				if (!validId(source.event)) throw new Error("The selected job has no event.");
				response = await this.api.getActiveJobs({ event: source.event, limit: rowLimit });
				break;
			case "recent_failures_same_event":
				if (!validId(source.event)) throw new Error("The selected job has no event.");
				response = await this.api.searchJobs({ query: `tags:_error event:${source.event} date:>=${this.lookbackStart()}`, limit: rowLimit, sort_dir: -1 });
				break;
			case "recent_same_plugin":
				if (!validId(source.plugin)) throw new Error("The selected job has no Plugin ID.");
				response = await this.api.searchJobs({ query: `plugin:${source.plugin} date:>=${this.lookbackStart()}`, limit: rowLimit, sort_dir: -1 });
				break;
			default:
				throw new Error("Unsupported related-job investigation mode.");
		}

		const rows = (response.rows || []).map(summarizeJob);
		this.incident.admitRelatedJobs(response.rows || []);
		return this.addEvidence("related-jobs", rows, this.config.maxLogResultBytes, { mode });
	}

	lookbackStart() {
		const root = this.incident.getJob(this.incident.rootId) || {};
		return Math.max(0, Math.floor((root.started || Date.now() / 1000) - this.config.lookbackSeconds));
	}

	addEvidence(source, data, maxBytes, meta) {
		const result = this.evidence.add(source, data, { maxBytes, meta });
		this.trace(`${source}: ${result.returned_bytes} bytes, truncated=${result.truncated}, remaining=${result.remaining_evidence_bytes}`);
		return result;
	}
}

function pruneMonitor(value) {
	if (!value || typeof value !== "object") return value;
	const source = value.data && typeof value.data === "object" ? value.data : value;
	return {
		date: value.date,
		epoch: value.epoch || value.epoch_div,
		cpu: source.cpu,
		memory: source.memory,
		load: source.load || source.load_avg,
		jobs: source.jobs,
		disk: source.disk || source.disks,
		network: source.network || source.net,
		alerts: value.alerts || source.alerts
	};
}

// search_snapshots already removes its heaviest fields unless verbose is set.
// Retain the remaining point-in-time server record because this is precisely
// the richer evidence that minute-by-minute monitor timelines cannot provide.
function pruneSnapshot(snapshot) {
	return {
		id: snapshot.id,
		type: snapshot.type,
		source: snapshot.source,
		date: snapshot.date,
		server: snapshot.server,
		hostname: snapshot.hostname,
		ip: snapshot.ip,
		groups: snapshot.groups,
		jobs: snapshot.jobs,
		alerts: snapshot.alerts,
		quickmon: snapshot.quickmon,
		data: snapshot.data
	};
}
