# KINETIQ

Model-agnostic execution-intelligence infrastructure for AI development, exposed through MCP. KINETIQ coordinates existing AI agents; it is not an AI model.

## Current build status

**Current phase: Phase 9 — Execution verification and correction loops (not started).**

Phases 0–8 pass their current automated CI exit checks on the development branch. The latest run passed 57/57 tests, type-check, Wrangler dry-run, local Worker/website smoke tests and official MCP SDK interoperability. The Roblox Studio adapter is read-only and has not been verified against a live Studio session; task execution, game edits and independent correction loops are not implemented yet.

See [build progress](docs/BUILD_PROGRESS.md), [architecture](docs/ARCHITECTURE.md), [MCP tool reference](docs/MCP_TOOLS.md), [skill authoring guide](docs/SKILL_AUTHORING.md), [protocol review](docs/PROTOCOL_REVIEW.md), [client verification](docs/CLIENT_VERIFICATION.md), and [Cloudflare deployment](docs/CLOUDFLARE.md).

## Requirements and setup

- Node.js >= 22.18.
- Install development dependencies with `npm install`.
- Set `KINETIQ_AUTH_TOKEN` to a bearer token of at least 32 characters.

Generate a cryptographically random token:

```sh
npm run auth:generate
```

The command prints a token once and does not save it. In PowerShell, set it for the current terminal before starting KINETIQ:

```powershell
$env:KINETIQ_AUTH_TOKEN = "paste-the-generated-token-here"
npm.cmd start
```

KINETIQ listens on `http://127.0.0.1:3333/mcp` by default. Health check: `http://127.0.0.1:3333/healthz`.

## Cloudflare website and remote MCP endpoint

The same Worker serves the existing static website and the hosted MCP endpoint. Requests under `/mcp` are handled by the Worker; all other paths are passed to the configured static-assets binding. Deployment and secret setup are documented in [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md).

The hosted Worker uses a single shared bearer token for this initial deployment. This is not OAuth and is not a per-user identity system. Do not distribute the shared token to untrusted users. OAuth and per-user authorization remain separate work.

## Verify locally

In a second terminal with the same `KINETIQ_AUTH_TOKEN` set:

```sh
npm test
npm run typecheck
npm run test:interop
```

The official MCP TypeScript v2 client test verifies protocol negotiation, core tool discovery/invocation, resource reading, prompt retrieval, skill listing/search/retrieval, and compatibility checking. GitHub Actions runs these checks on Node 24 for every push and pull request to `main`.

## OpenCode MCP configuration

Add the bearer header to the existing remote KINETIQ entry. Preserve your existing other MCP entries and settings:

```json
{
  "type": "remote",
  "url": "http://127.0.0.1:3333/mcp",
  "oauth": false,
  "headers": {
    "Authorization": "Bearer {env:KINETIQ_AUTH_TOKEN}"
  },
  "codemode": false
}
```

Set `KINETIQ_AUTH_TOKEN` in the environment used to launch OpenCode. The header-based token is not OAuth; `oauth: false` is intentional for this bearer-token mode.

## Local task orchestration

The local Node gateway now includes a persistent task-orchestration engine. An MCP client can create a dependency graph, inspect its state, claim ready tasks, record success/failure, recover expired worker leases, and cancel a plan. Dependencies must form an acyclic graph. Retries are bounded per task; once a dependency exhausts its retries, downstream tasks are blocked. Task results are limited to 32 KiB.

Task data is stored locally under `.kinetiq/tasks` by default. Set `KINETIQ_DATA_DIR` to move the local data directory. The store is single-process and filesystem-backed; it is not shared with the Cloudflare Worker and is not a distributed queue. KINETIQ records and schedules tasks but does not yet execute Roblox Studio or game-engine operations.

Available local task tools: `kinetiq_task_plan_create`, `kinetiq_task_plan_get`, `kinetiq_task_claim`, `kinetiq_task_complete`, `kinetiq_task_fail`, `kinetiq_task_recover`, and `kinetiq_task_plan_cancel`. The `complete` and `fail` operations require the exact `leaseToken` returned by the current claim.

## Roblox Studio local bridge

The optional Roblox Studio connector is disabled by default. To enable its local tools, set `KINETIQ_ROBLOX_STUDIO_ENABLED=true` before starting the Node gateway, then call `kinetiq_roblox_studio_connect`. It launches only Roblox's official built-in Studio MCP process from the standard Windows or macOS installation path. The bridge exposes a fixed read-only allowlist for Studio discovery/state, console output, script reads/search, game-tree search and instance inspection. `kinetiq_roblox_studio_observe` combines the current Studio state and console output into a bounded timestamped snapshot when the installed tool schemas permit it. It does not expose script edits, asset insertion, or Luau execution. The connection is local stdio and requires KINETIQ and Roblox Studio to run on the same computer. The Cloudflare Worker cannot access it and never registers these tools. Automated CI uses a fake MCP client; a real Studio session must be tested manually.

## Local project context

Set KINETIQ_PROJECT_ROOT to one explicit project directory before launching the local Node gateway to enable project-context tools. KINETIQ never accepts a new root path from an MCP call. The index is read-only and bounded: it scans at most 500 text files, 128 KiB per file, 4 MiB total, 2,000 directories and 20,000 directory entries (maximum 2,000 entries from any one directory). It skips secrets, binary files, symlinks, dependency folders and common build/cache outputs. The index stores file paths, sizes, modification times and hashes, not complete source contents. Search returns short excerpts, and exact file retrieval only works for paths in the latest index. Credential-like assignments and PEM private-key blocks are redacted from returned text. Reindex after changing project files.

Available tools when KINETIQ_PROJECT_ROOT is configured: kinetiq_project_index, kinetiq_project_search and kinetiq_project_file_read. These tools do not execute commands or modify project files. They run only in the local Node gateway, not the Cloudflare Worker.

## Skill engine

KINETIQ currently bundles two Roblox skills:

- `roblox-luau-engineering` — implementation planning, typed Luau practices, server/client ownership, and Studio verification.
- `roblox-debugging-diagnosis` — evidence-led reproduction, root-cause tracing, focused fixes, and regression verification.

MCP clients can list and filter skills, search metadata, retrieve the complete instructions for one skill, and check compatibility against an explicitly supplied platform, task category, and tool inventory. A skill is guidance and metadata, not executable code. The catalogue does not prove a client has the named tools. The local task orchestrator and read-only project/Studio adapters are available, while writable game-engine execution and independent verification/correction loops remain future work.

## Configuration

Local Node gateway:
- `KINETIQ_AUTH_TOKEN` — required bearer credential; minimum 32 characters.
- `KINETIQ_HOST` — loopback only; direct network binding is intentionally disabled.
- `KINETIQ_PORT` — HTTP port (default `3333`).
- `KINETIQ_LOG_LEVEL` — log verbosity.
- `KINETIQ_ALLOWED_ORIGINS` — comma-separated allowed browser origins.
- `KINETIQ_MAX_BODY_BYTES` — request body limit.
- `KINETIQ_TOOL_TIMEOUT_MS` — tool execution timeout.
- `KINETIQ_DATA_DIR` — local task and project-index data directory root.
- `KINETIQ_PROJECT_ROOT` — explicit local project directory that enables read-only indexing, search and optional check tools.
- `KINETIQ_PROJECT_CHECKS` — optional JSON array of owner-approved check definitions. Each entry has a unique `id`, absolute `command`, fixed `args` array and optional `timeoutMs` (500–120,000). Shell interpreters/scripts are rejected; MCP callers can invoke only configured IDs.
- `KINETIQ_ROBLOX_STUDIO_ENABLED` — set to `true` to register the opt-in local Roblox Studio connection/status/observation tools. A caller must still invoke `kinetiq_roblox_studio_connect` to start the connection.

Hosted Cloudflare Worker uses the `KINETIQ_AUTH_TOKEN` Worker secret plus optional `KINETIQ_MAX_BODY_BYTES`, `KINETIQ_TOOL_TIMEOUT_MS` and `KINETIQ_ALLOWED_ORIGINS` variables. See [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md).

## What's left to build

| Phase | Status | Scope |
|---|---|---|
| 0 — Inspection and plan | Complete | Repository inspection and build plan |
| 1 — Core foundations | Complete | Configuration, validation, registry, storage, errors, logging |
| 2 — MCP gateway | Complete | Streamable HTTP gateway and independent official-client verification |
| 3 — Authentication | Complete | Static bearer-token authentication; OAuth 2.1 provider/discovery remains future work |
| 4 — Skill engine | Complete | Catalogue metadata, list/search, full instruction retrieval, compatibility checks and Roblox starter skills |
| 5 — Orchestration | Complete (local) | Persistent local task DAGs, fencing-token leases, retries, recovery and failure propagation |
| 6 — Project context | Complete (local, read-only) | Bounded indexing, secret-aware search excerpts and hash-verified file retrieval |
| 7 — Roblox Studio adapter | Implemented (read-only) | Opt-in local stdio connection with a strict read-only allowlist; live Studio session still unverified |
| 8 — Studio perception | Implemented (read-only) | Timestamped Studio state and console snapshot; screenshot/image capture is not implemented |
| 9 — Verification | Partial | Owner-allowlisted local checks can run with bounded output/time; independent Studio execution, evidence-backed game verification and correction loops remain unimplemented |
| 10 — Integration | Not started | End-to-end platform integration and reliability |
| 11 — Documentation and deployment | In progress | Reproducible local guides; Cloudflare preview/deployment gate remains unresolved |

## Security boundary and limitations

- MCP requests require `Authorization: Bearer <token>`. The local verifier stores a SHA-256 digest and compares fixed-size digests using a constant-time function; the Worker computes and compares SHA-256 digests using Web Crypto.
- `/healthz` is intentionally unauthenticated and returns only process health.
- The local Node server remains loopback-only. The Cloudflare Worker terminates HTTPS at Cloudflare and requires a Worker secret for MCP calls. Same-origin requests are allowed by default; additional exact client origins must be configured explicitly.
- This is static bearer-token authentication, not a full OAuth 2.1 authorization-server implementation. OAuth discovery, PKCE sign-in, refresh-token lifecycle and hosted identity-provider integration remain unimplemented.
- The gateway currently has a JSON response path only; request-scoped SSE streaming, subscriptions and pagination are not implemented.
- The hosted Worker reuses only the registered core and skill-catalogue tools. It does not connect to a developer's local PC or Roblox Studio and cannot execute game edits yet.
