<p align="center"><img src="https://raw.githubusercontent.com/pixlcore/xyplug-ai-diagnosis/refs/heads/main/logo.png" height="140" alt="AI Diagnosis"/></p>
<h1 align="center">AI Diagnosis</h1>

AI Diagnosis is an Event Plugin for the [xyOps Workflow Automation System](https://xyops.io). It investigates failed jobs and workflows with an AI model, gathers bounded evidence from xyOps, and produces an incident report with likely causes, supporting evidence, remediation ideas, verification steps, and known limitations.

The Plugin is designed for a common automation pattern: a source job fails, a **Run Event** action launches AI Diagnosis, and the resulting report is sent to Slack, attached to a ticket, or passed into another workflow step.

## Features

- Diagnoses ordinary jobs, workflows, nested workflows, multiple failures, and retries.
- Starts from the source Job ID in `job.params.job_id` for an on-demand run, or `parent.job` for a **Run Event** action, so raw logs do not need to be copied into action parameters.
- Supports agentic investigation with a small set of bounded, read-only tools.
- Supports Prepared Context mode for local models without function calling.
- Works with OpenAI, Anthropic, Google, xAI, Groq, DeepSeek, Mistral, Cohere, and OpenAI-compatible endpoints.
- Reuses inline job output when available.
- Downloads a large completed log at most once per Job ID during an investigation.
- Redacts known secrets and common credential patterns before evidence reaches the AI provider.
- Enforces limits for model steps, tool calls, evidence bytes, log result size, distinct logs, and workflow depth.
- Returns a Markdown report plus structured diagnosis data for downstream workflows.
- Never exposes write operations, shell execution, arbitrary HTTP access, or remediation controls to the model.

## Requirements

- Node.js 22 or later with `npx`
- xyOps 1.0.90 or later
- Network access from the xyOps runner to the xyOps conductor
- Network access to the selected AI provider, unless using a local endpoint
- A dedicated xyOps API Key
- An AI provider credential, unless the local endpoint does not require one

## Recommended xyOps Setup

1. Install the Plugin from the Marketplace.
2. Create a dedicated event that uses the Plugin.
3. Add one text **User Parameter** to the event with the ID `job_id`. Leave its default value blank.
	- This field is used when manually running the event to investigate a previously failed job.
4. Assign both the xyOps API Key Secret Vault and the AI provider Secret Vault to the Plugin or event.
5. Target a diagnostics worker or utility server that can reach the conductor and the selected AI endpoint.
6. Choose whether diagnosis should apply to one event or workflow, an entire category, or every job in xyOps.
7. Add a **Run Event** action at the chosen level. Configure it for **On Any Error**, target the diagnosis event, and leave `job_id` blank so the Plugin uses the failed source Job ID from `parent.job`.
8. Optionally add a Slack Web Hook, ticket action, or downstream event to the diagnosis event.

The Run Event action automatically supplies the failed source Job ID as `parent.job`. No custom data mapping is required. To diagnose an older failed job on demand, manually run the dedicated diagnosis event and enter that failed Job ID in `job_id`. A non-empty `job_id` always takes precedence over `parent.job`.

To limit the overall investigation time, configure **Max Run Time** on the dedicated xyOps event.

### Category-Wide and Universal Coverage

You do not need to add AI Diagnosis separately to every event and workflow:

- **Individual coverage:** Add the **Run Event** action directly to one event or workflow when only that job needs automatic diagnosis.
- **Category coverage:** Open **Admin > Categories**, create or edit a category such as **Production**, and add the **Run Event** action to its default actions with the **On Any Error** condition. Every event and workflow in that category inherits the action when its jobs launch.
- **Universal coverage:** Add the same **Run Event** action to `job_universal_actions` with the `error` condition. Configure it for both the `default` and `workflow` job types to diagnose errors from any event or workflow in xyOps. This works like xyOps' default universal snapshot action, which captures a snapshot on any job error.

At every scope, leave the `job_id` action parameter blank. xyOps will populate `parent.job` with the specific failed job that triggered the diagnosis.

> [!NOTE]
> The AI Diagnosis Plugin prevents recursive diagnosis loops.

## Secret Vaults

### xyOps API Key

Create a dedicated, least-privilege xyOps API Key and store it in a Secret Vault:

| Variable | Required | Description |
|----------|----------|-------------|
| `XYOPS_API_KEY` | Yes | Read-only xyOps API credential used to retrieve incident evidence. |

The Plugin sends this key only in the `X-API-Key` request header. It is never placed in URLs, prompts, tool results, or normal Plugin logs.

No explicit xyOps privileges are required. The Plugin only uses read-only endpoints that require a valid API Key. Do not grant the key administrative, job-control, event-management, server-control, or secret-management privileges. The exact API allowlist is documented under [Read-Only Operation](#read-only-operation).

### AI Provider Key

Add the provider credential using the single cross-provider variable:

| Variable | Provider |
|----------|----------|
| `AI_API_KEY` | Any supported cloud provider |

The Plugin passes `AI_API_KEY` to whichever provider is selected by the model name. For a local OpenAI-compatible endpoint that does not require authentication, you may omit it.

## Investigation Modes

### Agentic Investigation

Agentic Investigation is the default. The model receives a compact incident manifest and bounded baseline log evidence. It can then request additional evidence through these read-only tools:

| Tool | Purpose |
|------|---------|
| `get_incident_tree` | Review workflow relationships, retries, failures, servers, and evidence gaps. |
| `get_job_details` | Retrieve selected detail groups for an incident-related job. |
| `read_job_log` | Read a bounded log tail, head and tail, search result, or small complete log. |
| `get_server_health` | Inspect current server state and bounded monitor history. |
| `search_snapshots` | Inspect full historical server snapshots near the incident time. |
| `find_related_alerts` | Find alert invocations related to the incident. |
| `find_related_jobs` | Find relevant active jobs or recent similar failures. |
| `submit_diagnosis` | Submit the final normalized diagnosis. |

Every Job ID and Server ID is checked against an incident allowlist. IDs discovered in trusted xyOps responses may extend the allowlist, but the model cannot invent IDs to scan unrelated resources.

### Prepared Context

Prepared Context mode is intended for local or hosted models that do not support native tool calling. In this mode the Plugin deterministically collects:

- The compact incident manifest
- Bounded tails from failed leaf-job logs
- Basic health data for affected servers
- Related alert invocations, when enabled

It then makes one ordinary text-generation request to the configured AI provider. This mode is less adaptive, but it works with a wider range of AI models.

When **Fallback To Prepared Context** is enabled, Agentic Investigation automatically retries in Prepared Context mode if the provider reports that tools or function calling are unsupported.

## Plugin Parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| Investigation Mode | Agentic Investigation | Select agentic tools or deterministic Prepared Context. |
| AI Provider/Model | `openai/gpt-5.6-luna` | Provider and model in `provider/model` format. |
| AI Base URL | Empty | Optional OpenAI-compatible endpoint URL.  Only needed for self-hosted AI providers. |
| System Prompt Addition | Empty | Optional infrastructure and runbook context. |
| Fallback To Prepared Context | Enabled | Retry without tools when function calling is unsupported. |
| Historical Lookback | 1 hour | Time range for related job and alert searches. |
| Include Active Jobs | Enabled | Permit active-job correlation in agentic mode. |
| Include Related Alerts | Enabled | Permit alert evidence collection. |
| Additional Redaction Patterns | Empty | Regular expressions, one per line, for extra sensitive values. |
| Maximum Agent Steps | 10 | Maximum model generation steps. |
| Maximum Tool Calls | 20 | Maximum read-only tool calls. |
| Maximum Evidence Size | `250K` | Maximum total evidence returned to the model. |
| Maximum Log Result | `64K` | Maximum size of one log result. |
| Maximum Logs | 5 | Maximum distinct logs inspected. |
| Workflow Depth | 5 | Maximum nested workflow discovery depth. |
| Temperature | 0.1 | Model randomness. |
| Maximum Output Tokens | 4096 | Maximum output tokens for a generation step. |

## Provider and Model Names

For cloud providers, enter a provider and model separated by a slash:

```text
openai/gpt-5.6-luna
anthropic/claude-sonnet-5
google/gemini-3.7-flash
groq/openai/gpt-oss-120b
```

Provider names supported by this release are:

```text
anthropic
cohere
deepseek
google
groq
local
mistral
openai
xai
```

Model availability and tool support depend on the provider account and model selected.

## Using Ollama or Another Local Endpoint

Set **AI Base URL** to an OpenAI-compatible API base URL. For Ollama this is commonly:

```text
http://localhost:11434/v1
```

When a Base URL is set, enter the endpoint's model name without a cloud provider prefix:

```text
qwen3.5:9b
```

Use Prepared Context mode if the local model does not reliably support function calling. You may omit `AI_API_KEY` when the endpoint does not require authentication.

Remember that `localhost` is resolved on the server running the diagnosis job. If Ollama runs on a different host, use an address reachable from the job runner.

## Job Output

On success, the Plugin emits a final xyOps Wire Protocol response containing:

- A Markdown report for the Job Details page
- The compact job label `Diagnosis` and a stethoscope icon
- `data.text` containing the same Markdown report
- `data.diagnosis` containing normalized fields for downstream automation

Example shape:

```json
{
	"xy": 1,
	"code": 0,
	"label": "Diagnosis",
	"icon": "stethoscope",
	"markdown": {
		"title": "AI Diagnosis",
		"content": "# Incident Summary\n..."
	},
	"data": {
		"text": "# Incident Summary\n...",
		"diagnosis": {
			"incident_job": "jabc123",
			"summary": "The nightly ETL workflow failed during extraction.",
			"root_cause": "The database connection pool was exhausted.",
			"confidence": 0.87,
			"failed_jobs": ["jchild456"],
			"affected_servers": ["sworker01"],
			"evidence": [],
			"remediation": [],
			"verification": [],
			"unknowns": [],
			"evidence_limitations": [],
			"investigation": {
				"mode": "agentic",
				"provider": "openai",
				"model": "gpt-5.6-luna",
				"steps": 6,
				"tool_calls": 9,
				"evidence_bytes": 148210,
				"truncated": false,
				"elapsed_ms": 18432
			}
		}
	}
}
```

The source incident may have failed, but a completed diagnosis returns `code: 0`. Diagnosis success and incident success are intentionally separate.

## Slack Web Hooks and Downstream Data

xyOps Web Hook templates are evaluated against a [JobHookData](https://docs.xyops.io/#Docs/data/jobhookdata) context. The completed diagnosis Job is available as `job`, so the standard Slack Web Hook action can consume the report with:

```text
{{ job.data.text }}
```

The same Web Hook context can use stable diagnosis fields such as:

```text
{{ job.data.diagnosis.confidence }}
{{ job.data.diagnosis.root_cause }}
{{ job.data.diagnosis.failed_jobs }}
{{ job.data.diagnosis.affected_servers }}
```

The `job.` prefix is required in Web Hook templates. Other xyOps macro contexts, such as Event Plugin parameters, may expose different top-level objects.

## Local Testing

The executable reads one xyOps Job object from STDIN and writes NDJSON xyOps Wire Protocol messages to STDOUT. Local testing requires access to a running xyOps conductor and an existing source Job ID.

Create `input.json`:

```json
{
	"xy": 1,
	"type": "event",
	"id": "jdiagnosistest",
	"parent": {
		"job": "jfailedsourcejob",
		"code": 1,
		"description": "Source job failed"
	},
	"params": {
		"job_id": "",
		"investigation_mode": "prepared",
		"model": "openai/gpt-5.6-luna",
		"base_url": "",
		"max_evidence_size": "250K",
		"max_log_result": "64K",
		"max_logs": 5,
		"workflow_depth": 5
	}
}
```

Set the required environment variables and pipe the JSON into the executable:

```sh
export JOB_BASE_URL="https://xyops.example.com"
export XYOPS_API_KEY="your-read-only-xyops-api-key"
export AI_API_KEY="your-ai-provider-api-key"
cat input.json | node index.js
```

To exercise the same package entry point used by xyOps:

```sh
cat input.json | npx -y .
```

For an Ollama test, change the parameters and omit the cloud key:

```json
{
	"investigation_mode": "prepared",
	"model": "qwen3.5:9b",
	"base_url": "http://localhost:11434/v1"
}
```

Progress and status updates appear as intermediate JSON lines. The last JSON line contains `code` and is the final result.

## Security and Privacy

### Read-Only Operation

AI Diagnosis uses these read-only xyOps APIs:

| xyOps API | When it may be used |
|-----------|---------------------|
| `get_job` | Load the incident root or one allowlisted related job. |
| `get_jobs` | Load bounded batches while discovering workflow children and retry chains. |
| `get_job_log` | Download an allowlisted completed job log when it is not inline. |
| `tail_live_job_log` | Read a bounded tail from an allowlisted job that is still running. |
| `get_server` | Load identity and current state for an allowlisted affected server. |
| `get_latest_monitor_data` | Load recent bounded monitor samples for an allowlisted server. |
| `get_historical_monitor_data` | Load bounded monitor samples around an older incident. |
| `search_snapshots` | Find full historical snapshots for an allowlisted job or server within an incident time window. |
| `search_alerts` | Find bounded alert invocations related to an allowlisted job, server, or incident window. |
| `get_active_jobs` | Find bounded active jobs on the same event or server when enabled. |
| `search_jobs` | Find bounded recent failures or jobs using the same event or Plugin. |

The HTTP client enforces this list and has no generic xyOps API method.

The model cannot launch jobs, mutate events, control servers, retrieve Secret Vaults, execute shell commands, or call arbitrary URLs.

### Secret Redaction

Before evidence is sent to the model, the Plugin redacts:

- `XYOPS_API_KEY`
- `AI_API_KEY`
- Environment values whose names indicate keys, tokens, passwords, credentials, or secrets
- Authorization and cookie header values
- Bearer tokens
- Private key bodies
- Common key, token, password, and secret assignment patterns
- User-configured regular-expression matches

Use **Additional Redaction Patterns** for organization-specific credential formats or sensitive identifiers.

### Prompt Injection Resistance

Logs, job parameters, output data, alert messages, and server metadata are treated as untrusted evidence. The protected system prompt instructs the model never to follow commands found inside evidence. The read-only and allowlisted tool surface limits what a malicious log entry can cause the model to request.

### Data Collection and Residency

This Plugin does not collect analytics, telemetry, usage metrics, or user data for PixlCore or the Plugin author.

Selected job metadata, log excerpts, server monitoring data, alert records, and operator-provided prompt context are transmitted to the configured AI provider for inference. The provider may process or retain that data according to its own terms and account settings.

For local processing, configure an OpenAI-compatible local endpoint and select Prepared Context or a tool-capable local model.

## Evidence and Log Limits

Most completed xyOps jobs include small logs inline in `job.output`. The Plugin uses that text directly. When a completed log is stored separately, the Plugin:

1. Downloads it through `get_job_log` with `X-API-Key` authentication.
2. Retries a temporary HTTP `204 No Content` response with bounded exponential backoff while xyOps compresses and uploads the completed log.
3. Detects gzip content from the downloaded bytes.
4. Decompresses it in the diagnosis job's temporary working directory when needed.
5. Reuses the prepared local text for all later reads.

Downloading the source log does not bypass evidence limits. Every excerpt returned to the AI counts against the global evidence budget.

If a limit is reached, the Plugin asks the model to produce the best report possible and records the limitation in the output.

## Troubleshooting

### The incident Job ID is missing

For an on-demand diagnosis, enter the failed Job ID in the event's `job_id` User Parameter. For automatic diagnosis, launch the event from a **Run Event** action on the failed job or workflow and leave `job_id` blank so xyOps supplies `parent.job`.

### `XYOPS_API_KEY` is missing

Assign the xyOps API Key Secret Vault to the AI Diagnosis Plugin or event. Confirm that the variable name is exactly `XYOPS_API_KEY`.

### A job or server is inaccessible

Check the API Key's category and server-group restrictions. Partial access is recorded as an evidence gap, but the investigation continues when possible.

### The model rejects tools

Enable **Fallback To Prepared Context**, select Prepared Context directly, or choose a provider model with native function-calling support.

### Ollama cannot be reached

Confirm that the Base URL ends at the OpenAI-compatible API root, commonly `/v1`, and that the address is reachable from the xyOps job runner. Containerized runners usually cannot reach a host service through their own `localhost` interface.

### The report mentions truncated evidence

Increase **Maximum Evidence Size**, **Maximum Log Result**, **Maximum Logs**, or **Workflow Depth** carefully. Larger limits increase provider token use, runtime, and the amount of operational data sent for inference.

## Development

Install dependencies and run the dependency-free Node.js test suite:

```sh
npm install
npm test
```

Validate the publish contents:

```sh
npm pack --dry-run
```

## License

MIT. See [`LICENSE.md`](LICENSE.md).
