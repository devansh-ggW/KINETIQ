# KINETIQ

Model-agnostic execution-intelligence infrastructure for AI development, exposed through MCP. KINETIQ coordinates existing AI agents; it is not an AI model.

## Current build status

**Current phase: Phase 2 — MCP gateway (verification in progress).**

The core and local Streamable HTTP gateway are implemented. Local regression tests pass. Phase 2 is not complete until the independent official MCP TypeScript SDK client can connect, discover the server's capabilities, list and invoke `kinetiq_ping`, and read the provided resource and prompt.

See [build progress](docs/BUILD_PROGRESS.md), [architecture](docs/ARCHITECTURE.md), and [independent client verification](docs/CLIENT_VERIFICATION.md).

## Run locally

Requires Node.js >= 22.18.

```sh
npm install
npm start
```

KINETIQ listens on `http://127.0.0.1:3333/mcp` by default. Health check: `http://127.0.0.1:3333/healthz`.

In a second terminal:

```sh
npm test
npm run typecheck
npm run test:interop
```

`test:interop` uses the official MCP TypeScript v2 client as an independent client. The Phase 2 GitHub Actions workflow runs unit tests, type checking, starts KINETIQ, and executes this interoperability test on Node 24. It tests protocol-era discovery, tool discovery and invocation, resource listing/reading, and prompt listing/retrieval. See [the verification guide](docs/CLIENT_VERIFICATION.md).

## OpenCode MCP configuration

Use the endpoint `http://127.0.0.1:3333/mcp` as a remote MCP server while KINETIQ is running. The server is loopback-only at this stage.

## Configuration

- `KINETIQ_HOST` — loopback host only.
- `KINETIQ_PORT` — HTTP port.
- `KINETIQ_LOG_LEVEL` — log verbosity.
- `KINETIQ_ALLOWED_ORIGINS` — comma-separated allowed origins.
- `KINETIQ_MAX_BODY_BYTES` — request body limit.
- `KINETIQ_TOOL_TIMEOUT_MS` — tool execution timeout.

## What's left to build

| Phase | Status | Scope |
|---|---|---|
| 0 — Inspection and plan | Complete | Repository inspection and build plan |
| 1 — Core foundations | Complete | Configuration, validation, registry, storage, errors, logging |
| 2 — MCP gateway | **In progress** | Independent maintained-client verification; remaining protocol gaps are tracked in `docs/PROTOCOL_REVIEW.md` |
| 3 — Authentication | Not started | Authenticated requests and rejection of unauthorized access |
| 4 — Skills | Not started | Skill registration, discovery, retrieval and compatibility |
| 5 — Orchestration | Not started | Task decomposition, dependencies, state transitions and recovery |
| 6 — Project context | Not started | Project indexing and relevant context retrieval |
| 7 — Execution adapters | Not started | Adapter contracts and Roblox Studio operations |
| 8 — Perception | Not started | Normalized scene, screenshot, log and runtime observations |
| 9 — Verification | Not started | Execute, detect failure, correct and re-verify loops |
| 10 — Integration | Not started | End-to-end platform integration and reliability |
| 11 — Documentation and deployment | Not started | Reproducible setup, deployment and operational guides |

## Current limitations

- No authentication: bind is restricted to loopback; do not expose this server to a network.
- JSON response path only; request-scoped SSE streaming is not implemented.
- No subscriptions or pagination yet.
