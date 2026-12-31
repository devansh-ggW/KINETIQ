# KINETIQ

Model-agnostic execution-intelligence infrastructure for AI development, exposed through MCP. KINETIQ coordinates existing AI agents; it is not an AI model.

## Current build status

**Current phase: Phase 4 — Skill engine (not started).**

Phases 0–2 are complete. The MCP gateway passed the independent official MCP TypeScript SDK test in GitHub Actions on Node 24. Phase 3 is complete: mandatory bearer-token authentication, credential generation, unauthorized-request rejection, and authenticated official-client verification all passed. It does not provide an OAuth authorization server or one-click OAuth sign-in.

See [build progress](docs/BUILD_PROGRESS.md), [architecture](docs/ARCHITECTURE.md), [protocol review](docs/PROTOCOL_REVIEW.md), and [client verification](docs/CLIENT_VERIFICATION.md).

## Requirements

- Node.js >= 22.18.
- Install the pinned development tools once with `npm install`.
- A KINETIQ bearer token of at least 32 characters.

Generate a cryptographically random token:

```sh
npm run auth:generate
```

The command prints a token once and does not save it. Set it in your environment before starting KINETIQ. In PowerShell, for the current terminal:

```powershell
$env:KINETIQ_AUTH_TOKEN = "paste-the-generated-token-here"
npm.cmd start
```

For a persistent Windows user environment variable, use the Windows Environment Variables settings and reopen terminals/OpenCode afterwards. Do not commit the token or paste it into shared logs.

KINETIQ listens on `http://127.0.0.1:3333/mcp` by default. The unauthenticated health endpoint is `http://127.0.0.1:3333/healthz`.

## Tests

In a second terminal where the same `KINETIQ_AUTH_TOKEN` is set:

```sh
npm test
npm run typecheck
npm run test:interop
```

The official MCP TypeScript v2 client test uses the bearer token, negotiates the protocol, discovers and invokes `kinetiq_ping`, and reads the server-info resource and connection-test prompt. GitHub Actions runs these checks on Node 24 for every push and pull request to `main`. The authenticated Phase 3 run passed: [GitHub Actions run 53008546720](https://github.com/devansh-ggW/KINETIQ/actions/runs/53008546720).

## OpenCode MCP configuration

Add the bearer header to the existing remote KINETIQ entry. Keep the current URL and your existing MCP settings:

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

OpenCode's current MCP configuration supports environment-variable substitution in remote headers. Set `KINETIQ_AUTH_TOKEN` in the environment used to launch OpenCode. The header-based token is not OAuth; `oauth: false` is intentional for this bearer-token mode.

## Configuration

- `KINETIQ_AUTH_TOKEN` — required bearer credential; minimum 32 characters.
- `KINETIQ_HOST` — loopback only; direct network binding is intentionally disabled.
- `KINETIQ_PORT` — HTTP port (default `3333`).
- `KINETIQ_LOG_LEVEL` — log verbosity.
- `KINETIQ_ALLOWED_ORIGINS` — comma-separated allowed browser origins.
- `KINETIQ_MAX_BODY_BYTES` — request body limit.
- `KINETIQ_TOOL_TIMEOUT_MS` — tool execution timeout.

## What's left to build

| Phase | Status | Scope |
|---|---|---|
| 0 — Inspection and plan | Complete | Repository inspection and build plan |
| 1 — Core foundations | Complete | Configuration, validation, registry, storage, errors, logging |
| 2 — MCP gateway | Complete | Streamable HTTP gateway and independent official-client verification |
| 3 — Authentication | Complete | Bearer-token authentication and authenticated official-client verification; OAuth 2.1 provider/discovery remains future work |
| 4 — Skill engine | **Current / not started** | Skill registration, discovery, retrieval and compatibility |
| 5 — Orchestration | Not started | Task decomposition, dependencies, state transitions and recovery |
| 6 — Project context | Not started | Project indexing and relevant context retrieval |
| 7 — Execution adapters | Not started | Adapter contracts and Roblox Studio operations |
| 8 — Perception | Not started | Normalized scene, screenshot, log and runtime observations |
| 9 — Verification | Not started | Execute, detect failure, correct and re-verify loops |
| 10 — Integration | Not started | End-to-end platform integration and reliability |
| 11 — Documentation and deployment | Not started | Reproducible setup, deployment and operational guides |

## Security boundary and limitations

- MCP requests require `Authorization: Bearer <token>`. The token is hashed with SHA-256 and compared using a constant-time digest comparison; the raw expected token is not retained by the verifier.
- `/healthz` is intentionally unauthenticated and returns only process health.
- Direct network binding remains disabled. The current HTTP server is loopback-only and does not terminate TLS. Do not expose it through a public tunnel or reverse proxy.
- This is static bearer-token authentication, not a full OAuth 2.1 authorization server/resource-metadata implementation. OAuth discovery, PKCE sign-in, refresh-token lifecycle and hosted identity-provider integration remain unimplemented.
- JSON response path only; request-scoped SSE streaming is not implemented. Subscriptions and pagination are also not implemented.
