import { compactObject, validId } from "./util.js";

// Build a compact, deterministic incident tree from ordinary jobs and workflows.
export class IncidentBuilder {
	constructor({ api, maxDepth = 5, trace }) {
		this.api = api;
		this.maxDepth = maxDepth;
		this.trace = trace || (() => {});
		this.jobs = new Map();
		this.jobSummaries = new Map();
		this.jobIds = new Set();
		this.serverIds = new Set();
		this.serverSummaries = new Map();
		this.relations = [];
		this.gaps = [];
		this.depthLimited = false;
	}

	async build(rootId) {
		const id = validId(rootId);
		if (!id) throw new Error("The parent Job ID is invalid.");

		const root = await this.api.getJob(id);
		if (!root) throw new Error(`Parent job was not found: ${id}`);
		this.rootId = id;
		this.registerJob(root);
		this.trace(`Incident root identified: ${id}`);

		await this.discoverJob(root, 0);
		await this.discoverRetryChain(root);
		await this.loadServerSummaries();

		const summaries = [...this.jobSummaries.values()];
		const childParents = new Set(this.relations.map((item) => item.parent));
		const finalLeafJobs = summaries.filter((job) => {
			return !childParents.has(job.id) && !job.retried && job.code;
		});

		this.manifest = {
			incident_job: this.rootId,
			root: this.jobSummaries.get(this.rootId),
			jobs: summaries,
			relations: this.relations,
			failed_jobs: finalLeafJobs.filter((job) => !["warning"].includes(job.code)).map((job) => job.id),
			warning_jobs: finalLeafJobs.filter((job) => job.code === "warning").map((job) => job.id),
			affected_servers: [...this.serverIds],
			servers: [...this.serverSummaries.values()],
			gaps: this.gaps,
			workflow_depth_limited: this.depthLimited
		};
		return this.manifest;
	}

	// Load friendly names for affected servers once.  XyOpsClient caches these
	// get_server responses, so later health checks can reuse the same records.
	async loadServerSummaries() {
		if (typeof this.api.getServer !== "function") return;
		await Promise.all([...this.serverIds].map(async (id) => {
			try {
				const response = await this.api.getServer(id);
				const server = response?.server || response || {};
				this.serverSummaries.set(id, compactObject({
					id,
					title: server.title,
					hostname: server.hostname
				}));
			}
			catch (error) {
				// A missing server record should not prevent diagnosis of the jobs.
				this.trace(`Server identity unavailable for ${id}: ${error.message}`);
			}
		}));
	}

	registerJob(job, fallback = {}) {
		const id = validId(job?.id || fallback.id);
		if (!id) return null;
		const merged = { ...fallback, ...job, id };
		this.jobIds.add(id);
		if (job && !job.err) this.jobs.set(id, job);
		const summary = summarizeJob(merged);
		this.jobSummaries.set(id, { ...(this.jobSummaries.get(id) || {}), ...summary });
		if (validId(summary.server)) this.serverIds.add(summary.server);
		return summary;
	}

	async discoverJob(job, depth) {
		if (!job || job.err) return;
		if (job.type !== "workflow" || !job.workflow?.jobs) return;
		if (depth >= this.maxDepth) {
			this.depthLimited = true;
			return;
		}

		const nodeMap = new Map((job.workflow.nodes || []).map((node) => [node.id, node]));
		const stubs = [];
		for (const [nodeId, nodeJobs] of Object.entries(job.workflow.jobs)) {
			for (const stub of nodeJobs || []) {
				const childId = validId(stub.id);
				if (!childId) continue;
				const node = nodeMap.get(nodeId) || {};
				this.registerJob(null, { ...stub, id: childId });
				this.relations.push(compactObject({
					parent: job.id,
					child: childId,
					reason: "workflow",
					node: nodeId,
					node_title: node.title,
					node_type: node.type
				}));
				stubs.push(stub);
			}
		}

		// Fetch complete child records in one bounded API call.
		const ids = stubs.map((stub) => validId(stub.id)).filter(Boolean);
		const records = await this.api.getJobs(ids, true);
		for (let index = 0; index < ids.length; index++) {
			const record = records[index];
			if (!record || record.err) {
				this.gaps.push({ job_id: ids[index], reason: record?.err || "Job was inaccessible." });
				continue;
			}
			this.registerJob(record);
			await this.discoverJob(record, depth + 1);
		}
	}

	async discoverRetryChain(root) {
		const queued = [];
		if (validId(root.retry_prev)) queued.push({ id: root.retry_prev, reason: "retry_previous" });
		for (const child of root.jobs || []) {
			if (child.reason === "retry" && validId(child.id)) queued.push({ id: child.id, reason: "retry_next" });
		}

		const seen = new Set([root.id]);
		while (queued.length && seen.size < 25) {
			const item = queued.shift();
			if (seen.has(item.id)) continue;
			seen.add(item.id);
			try {
				const job = await this.api.getJob(item.id);
				this.registerJob(job);
				this.relations.push({ parent: root.id, child: item.id, reason: item.reason });
				if (validId(job.retry_prev)) queued.push({ id: job.retry_prev, reason: "retry_previous" });
				for (const child of job.jobs || []) {
					if (child.reason === "retry" && validId(child.id)) queued.push({ id: child.id, reason: "retry_next" });
				}
			}
			catch (error) {
				this.gaps.push({ job_id: item.id, reason: error.message });
			}
		}
	}

	allowsJob(id) {
		return this.jobIds.has(validId(id));
	}

	allowsServer(id) {
		return this.serverIds.has(validId(id));
	}

	getJob(id) {
		return this.jobs.get(validId(id));
	}

	async loadAllowedJob(id) {
		const jobId = validId(id);
		if (!this.allowsJob(jobId)) throw new Error("Job ID is outside this incident's evidence allowlist.");
		if (this.jobs.has(jobId)) return this.jobs.get(jobId);
		const job = await this.api.getJob(jobId);
		this.registerJob(job);
		return job;
	}

	// Related search results become inspectable only after xyOps returns them.
	admitRelatedJobs(rows) {
		for (const job of rows || []) this.registerJob(job);
	}
}

// Avoid sending heavy output, actions, secrets, and input data in the manifest.
export function summarizeJob(job) {
	return compactObject({
		id: validId(job.id),
		type: job.type || "event",
		event: job.event,
		plugin: job.plugin,
		state: job.state,
		code: job.code,
		description: job.description,
		server: job.server,
		started: job.started,
		completed: job.completed,
		elapsed: job.elapsed,
		retried: job.retried || undefined,
		retry_count: job.retry_count,
		retry_prev: job.retry_prev,
		label: job.label,
		tags: Array.isArray(job.tags) ? job.tags.slice(0, 20) : undefined,
		log_file_size: job.log_file_size,
		has_inline_output: typeof job.output === "string" && job.output.length > 0,
		workflow_parent: job.workflow?.job,
		workflow_node: job.workflow?.node,
		parent_job: job.parent?.job,
		alerted: job.alerted || undefined,
		limited: job.limited || undefined
	});
}

// Return only diagnostically useful detail groups requested by the model.
export function selectJobDetails(job, groups = []) {
	const requested = new Set(groups);
	const result = { summary: summarizeJob(job) };
	if (requested.has("parameters")) result.parameters = { params: job.params, env_names: Object.keys(job.env || {}) };
	if (requested.has("input")) result.input = job.input;
	if (requested.has("output")) result.output = { data: job.data, description: job.description };
	if (requested.has("activity")) result.activity = job.activity;
	if (requested.has("performance")) result.performance = {
		cpu: job.cpu,
		mem: job.mem,
		disk: job.disk,
		net: job.net,
		timelines: job.timelines
	};
	if (requested.has("files")) result.files = job.files;
	if (requested.has("tags")) result.tags = job.tags;
	return result;
}
